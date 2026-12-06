/**
 * Browser mesh transport for OmniNode.
 *
 *  - Resilient WebSocket connection to the Mesh Router with exponential-backoff auto-reconnect.
 *  - Offline Queue (Store-and-Forward on the device): while the socket is down or
 *    `navigator.onLine === false`, frames are kept locally (persisted) and flushed on
 *    reconnection in strict priority order CRITICAL → HIGH → MEDIUM → LOW (FIFO within a priority).
 *  - Optional Web Serial bridge to a USB ESP32 LoRa board (`connectPhysicalLoRaUSB`).
 *
 * Usage (Agents 3/4):
 *   const mesh = getMeshClient({ role: 'CITIZEN_PHONE', label: 'Anna' });
 *   mesh.on('frame', (bytes) => { const pkt = decodePacket(bytes); ... });
 *   mesh.on('hop', (e) => animate(e));
 *   mesh.connect();
 *   mesh.send(encodePacket(...));    // → 'SENT' | 'QUEUED'
 */
import { Priority, type PacketHopEvent } from '../shared/contracts';
import { bytesToHex, hexToBytes, validateFrame, type FrameHeader } from './frameHeader';
import { LruSet } from './lruSet';
import {
  MESH_DEFAULT_PORT,
  MESH_WS_PATH,
  parseServerMessage,
  type ClientControlMessage,
  type NodeRole,
  type PacketDeliveredEvent,
  type PacketDroppedEvent,
  type PacketStoredEvent,
  type TopologySnapshot,
} from './meshProtocol';

// ---------------------------------------------------------------- types

export type ConnectionStatus = 'IDLE' | 'CONNECTING' | 'ONLINE' | 'OFFLINE';
export type SendResult = 'SENT' | 'QUEUED';
export type FrameSource = 'MESH' | 'USB_LORA';

export interface QueuedFrame {
  packetId: string;
  priority: Priority;
  frameHex: string;
  queuedAt: number;
}

/** Persistence for the outbound queue. Agent 1 can plug in Dexie's `outboundQueue` table here. */
export interface OutboundQueueStorage {
  load(): QueuedFrame[] | Promise<QueuedFrame[]>;
  save(items: QueuedFrame[]): void | Promise<void>;
}

export interface MeshClientEvents {
  frame: (frame: Uint8Array, info: { header: FrameHeader; source: FrameSource }) => void;
  hop: (event: PacketHopEvent) => void;
  topology: (topology: TopologySnapshot) => void;
  dropped: (event: PacketDroppedEvent) => void;
  stored: (event: PacketStoredEvent) => void;
  delivered: (event: PacketDeliveredEvent) => void;
  status: (status: ConnectionStatus) => void;
  registered: (nodeId: string | null) => void;
  /** Outbound queue length changed. */
  queue: (length: number) => void;
  /** A frame left this device towards the mesh (immediately or during a flush). */
  sent: (packetId: string) => void;
  usb: (connected: boolean) => void;
  error: (message: string) => void;
}

export interface MeshClientOptions {
  /** Default: same-origin `ws(s)://<host>/mesh` in the browser, `ws://localhost:8080/mesh` elsewhere. */
  url?: string;
  role: NodeRole;
  label?: string;
  lat?: number;
  lon?: number;
  /** Node to bind to. For phones, defaults to the id persisted from the previous session. */
  nodeId?: string;
  /** Default: localStorage when available, otherwise in-memory. */
  queueStorage?: OutboundQueueStorage;
  reconnectMinDelayMs?: number;
  reconnectMaxDelayMs?: number;
  /** Max frames kept in the offline queue (oldest LOW-priority frames are evicted first). */
  maxQueueSize?: number;
}

export interface UsbLoRaOptions {
  baudRate?: number;
  /** Write frames received from the mesh to the radio (device acts as a LoRa relay). Default true. */
  bridgeMeshToRadio?: boolean;
  /** Inject frames received over the air into the mesh. Default true. */
  forwardRadioToMesh?: boolean;
}

// ---------------------------------------------------------------- storage helpers

function safeLocalStorage(): Storage | null {
  try {
    if (typeof window === 'undefined' || typeof localStorage === 'undefined') return null;
    const probe = '__aegis_probe__';
    localStorage.setItem(probe, '1');
    localStorage.removeItem(probe);
    return localStorage;
  } catch {
    return null;
  }
}

export function memoryQueueStorage(): OutboundQueueStorage {
  let items: QueuedFrame[] = [];
  return {
    load: () => items.slice(),
    save: (next) => {
      items = next.slice();
    },
  };
}

export function localStorageQueueStorage(key = 'aegis.outboundQueue'): OutboundQueueStorage | null {
  const ls = safeLocalStorage();
  if (!ls) return null;
  return {
    load: () => {
      try {
        const parsed = JSON.parse(ls.getItem(key) ?? '[]');
        return Array.isArray(parsed) ? parsed : [];
      } catch {
        return [];
      }
    },
    save: (items) => ls.setItem(key, JSON.stringify(items)),
  };
}

function defaultUrl(): string {
  if (typeof location !== 'undefined' && location.host) {
    return `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}${MESH_WS_PATH}`;
  }
  return `ws://localhost:${MESH_DEFAULT_PORT}${MESH_WS_PATH}`;
}

function networkUp(): boolean {
  return typeof navigator === 'undefined' || (navigator as Navigator).onLine !== false;
}

// Minimal Web Serial typings (not in lib.dom for all TS versions).
interface SerialPortLike {
  open(options: { baudRate: number }): Promise<void>;
  close(): Promise<void>;
  readable: ReadableStream<Uint8Array> | null;
  writable: WritableStream<Uint8Array> | null;
}

// ---------------------------------------------------------------- client

export class MeshClient {
  private ws: WebSocket | null = null;
  private _status: ConnectionStatus = 'IDLE';
  private _nodeId: string | null;
  private registered = false;
  private manualClose = false;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private queue: QueuedFrame[] = [];
  private readonly storage: OutboundQueueStorage;
  private readonly ready: Promise<void>;
  private readonly listeners: { [K in keyof MeshClientEvents]?: Set<MeshClientEvents[K]> } = {};
  private readonly opts: Required<Pick<MeshClientOptions, 'url' | 'reconnectMinDelayMs' | 'reconnectMaxDelayMs' | 'maxQueueSize'>> &
    MeshClientOptions;
  private readonly nodeIdKey: string;
  private windowHandlersInstalled = false;

  // Web Serial
  private usbPort: SerialPortLike | null = null;
  private usbWriter: WritableStreamDefaultWriter<Uint8Array> | null = null;
  private usbReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private usbOptions: Required<UsbLoRaOptions> = { baudRate: 115200, bridgeMeshToRadio: true, forwardRadioToMesh: true };
  private readonly fromRadio = new LruSet<string>(1000);

  constructor(options: MeshClientOptions) {
    this.opts = {
      ...options,
      url: options.url ?? defaultUrl(),
      reconnectMinDelayMs: options.reconnectMinDelayMs ?? 500,
      reconnectMaxDelayMs: options.reconnectMaxDelayMs ?? 10_000,
      maxQueueSize: options.maxQueueSize ?? 500,
    };
    this.nodeIdKey = `aegis.meshNodeId.${options.role}`;
    this._nodeId = options.nodeId ?? (options.role === 'CITIZEN_PHONE' ? safeLocalStorage()?.getItem(this.nodeIdKey) ?? null : null);
    this.storage = options.queueStorage ?? localStorageQueueStorage() ?? memoryQueueStorage();
    this.ready = Promise.resolve(this.storage.load())
      .then((items) => {
        const known = new Set(this.queue.map((q) => q.packetId));
        this.queue = [...items.filter((i) => !known.has(i.packetId)), ...this.queue];
        this.emit('queue', this.queue.length);
      })
      .catch(() => undefined);
  }

  // ------------------------------------------------------------ public API

  get status(): ConnectionStatus {
    return this._status;
  }

  get nodeId(): string | null {
    return this._nodeId;
  }

  get queueLength(): number {
    return this.queue.length;
  }

  get usbConnected(): boolean {
    return this.usbPort !== null;
  }

  /** Snapshot of the offline queue in flush order. */
  getQueuedFrames(): QueuedFrame[] {
    return this.sortedQueue();
  }

  on<K extends keyof MeshClientEvents>(event: K, listener: MeshClientEvents[K]): () => void {
    const store = this.listeners as Record<K, Set<MeshClientEvents[K]> | undefined>;
    const set = (store[event] ??= new Set<MeshClientEvents[K]>());
    set.add(listener);
    return () => set.delete(listener);
  }

  connect(): void {
    this.manualClose = false;
    this.installWindowHandlers();
    if (this.ws) return;
    this.clearReconnectTimer();
    this.setStatus(this.reconnectAttempt === 0 ? 'CONNECTING' : this._status);
    let ws: WebSocket;
    try {
      ws = new WebSocket(this.opts.url);
    } catch (err) {
      this.emit('error', `WebSocket error: ${(err as Error).message}`);
      this.scheduleReconnect();
      return;
    }
    ws.binaryType = 'arraybuffer';
    this.ws = ws;

    ws.onopen = () => {
      this.sendControl({
        type: 'REGISTER_NODE',
        role: this.opts.role,
        nodeId: this._nodeId ?? undefined,
        label: this.opts.label,
        lat: this.opts.lat,
        lon: this.opts.lon,
      });
    };
    ws.onmessage = (ev: MessageEvent) => this.handleMessage(ev.data);
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.registered = false;
      this.setStatus('OFFLINE');
      if (!this.manualClose) this.scheduleReconnect();
    };
    ws.onerror = () => {
      /* onclose follows */
    };
  }

  disconnect(): void {
    this.manualClose = true;
    this.clearReconnectTimer();
    const ws = this.ws;
    this.ws = null;
    this.registered = false;
    ws?.close();
    this.setStatus('IDLE');
  }

  /**
   * Sends an OMNI-BIN-v1 frame into the mesh. Never throws for connectivity reasons:
   * if the mesh is unreachable the frame is queued and flushed later by priority.
   * Throws only for malformed frames.
   */
  send(frame: Uint8Array): SendResult {
    const v = validateFrame(frame);
    if (!v.ok) throw new Error(`Invalid OmniNode frame: ${v.reason}`);
    const copy = frame.slice();
    this.writeToRadio(copy, v.header.packetId);
    if (this.canSendNow() && this.queue.length === 0) {
      this.ws!.send(copy);
      this.emit('sent', v.header.packetId);
      return 'SENT';
    }
    // Queue non-empty (or link down): join the queue so the flush keeps strict priority order.
    this.enqueue(copy, v.header);
    void this.flush();
    return 'QUEUED';
  }

  toggleNodeStatus(nodeId: string, online: boolean): void {
    this.sendControl({ type: 'TOGGLE_NODE_STATUS', nodeId, online });
  }

  moveNode(lat: number, lon: number, nodeId: string | null = this._nodeId): void {
    if (!nodeId) return;
    if (nodeId === this._nodeId) {
      this.opts.lat = lat;
      this.opts.lon = lon;
    }
    this.sendControl({ type: 'MOVE_NODE', nodeId, lat, lon });
  }

  requestTopology(): void {
    this.sendControl({ type: 'TOPOLOGY_SNAPSHOT' });
  }

  resetSimulation(): void {
    this.sendControl({ type: 'RESET_SIMULATION' });
  }

  /** Forces a flush attempt (normally automatic). Resolves once persisted items are loaded. */
  async flush(): Promise<void> {
    await this.ready;
    if (!this.canSendNow() || this.queue.length === 0) return;
    const ordered = this.sortedQueue();
    const sent = new Set<string>();
    for (const item of ordered) {
      if (!this.canSendNow()) break;
      this.ws!.send(hexToBytes(item.frameHex) as Uint8Array<ArrayBuffer>);
      sent.add(item.packetId);
      this.emit('sent', item.packetId);
    }
    if (sent.size) {
      this.queue = this.queue.filter((q) => !sent.has(q.packetId));
      this.persist();
    }
  }

  // ------------------------------------------------------------ Web Serial (USB LoRa)

  /** Must be called from a user gesture (click). Chrome/Edge desktop only. */
  async connectPhysicalLoRaUSB(options: UsbLoRaOptions = {}): Promise<void> {
    const serial = typeof navigator !== 'undefined' ? (navigator as any).serial : undefined;
    if (!serial) throw new Error('Web Serial API niedostępne — użyj Chrome/Edge na komputerze (lub mostu serialport na serwerze).');
    if (this.usbPort) return;
    this.usbOptions = { ...this.usbOptions, ...options };
    const port: SerialPortLike = await serial.requestPort();
    await port.open({ baudRate: this.usbOptions.baudRate });
    this.usbPort = port;
    this.usbWriter = port.writable?.getWriter() ?? null;
    this.emit('usb', true);
    void this.usbReadLoop(port);
  }

  async disconnectPhysicalLoRaUSB(): Promise<void> {
    const port = this.usbPort;
    if (!port) return;
    this.usbPort = null;
    try {
      await this.usbReader?.cancel();
      this.usbReader?.releaseLock();
      this.usbWriter?.releaseLock();
      await port.close();
    } catch {
      /* port already gone */
    }
    this.usbReader = null;
    this.usbWriter = null;
    this.emit('usb', false);
  }

  private async usbReadLoop(port: SerialPortLike): Promise<void> {
    if (!port.readable) return;
    const reader = port.readable.getReader();
    this.usbReader = reader;
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let nl: number;
        while ((nl = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, nl).trim();
          buffer = buffer.slice(nl + 1);
          this.handleRadioLine(line);
        }
        if (buffer.length > 4096) buffer = '';
      }
    } catch (err) {
      this.emit('error', `USB LoRa: ${(err as Error).message}`);
    } finally {
      if (this.usbPort === port) void this.disconnectPhysicalLoRaUSB();
    }
  }

  private handleRadioLine(line: string): void {
    if (!/^([0-9a-fA-F]{2})+$/.test(line)) return; // firmware log line
    const frame = hexToBytes(line);
    const v = validateFrame(frame);
    if (!v.ok || this.fromRadio.has(v.header.packetId)) return;
    this.fromRadio.add(v.header.packetId);
    this.emit('frame', frame, { header: v.header, source: 'USB_LORA' });
    if (this.usbOptions.forwardRadioToMesh) {
      if (this.canSendNow() && this.queue.length === 0) {
        this.ws!.send(frame as Uint8Array<ArrayBuffer>);
        this.emit('sent', v.header.packetId);
      } else {
        this.enqueue(frame, v.header);
        void this.flush();
      }
    }
  }

  private writeToRadio(frame: Uint8Array, packetId: string): void {
    if (!this.usbWriter || this.fromRadio.has(packetId)) return;
    this.fromRadio.add(packetId);
    this.usbWriter.write(new TextEncoder().encode(bytesToHex(frame) + '\n')).catch((err) => {
      this.emit('error', `USB LoRa write failed: ${(err as Error).message}`);
    });
  }

  // ------------------------------------------------------------ internals

  private emit<K extends keyof MeshClientEvents>(event: K, ...args: Parameters<MeshClientEvents[K]>): void {
    const set = this.listeners[event];
    if (!set) return;
    for (const l of set) {
      try {
        (l as (...a: Parameters<MeshClientEvents[K]>) => void)(...args);
      } catch (err) {
        console.error(`[meshClient] listener for "${event}" threw`, err);
      }
    }
  }

  private setStatus(status: ConnectionStatus): void {
    if (this._status === status) return;
    this._status = status;
    this.emit('status', status);
  }

  private canSendNow(): boolean {
    return !!this.ws && this.ws.readyState === WebSocket.OPEN && this.registered && networkUp();
  }

  private sendControl(msg: ClientControlMessage): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(msg));
    return true;
  }

  private handleMessage(data: unknown): void {
    if (typeof data !== 'string') {
      const frame = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data as ArrayBufferLike);
      const v = validateFrame(frame);
      if (!v.ok) return this.emit('error', `Malformed frame from mesh: ${v.reason}`);
      this.emit('frame', frame, { header: v.header, source: 'MESH' });
      if (this.usbOptions.bridgeMeshToRadio) this.writeToRadio(frame, v.header.packetId);
      return;
    }
    const msg = parseServerMessage(data);
    if (!msg) return;
    switch (msg.type) {
      case 'REGISTERED':
        this.registered = true;
        this._nodeId = msg.nodeId;
        this.reconnectAttempt = 0;
        if (msg.nodeId && this.opts.role === 'CITIZEN_PHONE') safeLocalStorage()?.setItem(this.nodeIdKey, msg.nodeId);
        this.setStatus(networkUp() ? 'ONLINE' : 'OFFLINE');
        this.emit('registered', msg.nodeId);
        void this.flush();
        return;
      case 'TOPOLOGY_SNAPSHOT':
        return this.emit('topology', msg.topology);
      case 'PACKET_HOP':
        return this.emit('hop', msg.event);
      case 'PACKET_DROPPED':
        return this.emit('dropped', msg.event);
      case 'PACKET_STORED':
        return this.emit('stored', msg.event);
      case 'PACKET_DELIVERED':
        return this.emit('delivered', msg.event);
      case 'ERROR':
        return this.emit('error', msg.message);
    }
  }

  private sortedQueue(): QueuedFrame[] {
    return this.queue.slice().sort((a, b) => a.priority - b.priority || a.queuedAt - b.queuedAt);
  }

  private enqueue(frame: Uint8Array, header: FrameHeader): void {
    if (this.queue.some((q) => q.packetId === header.packetId)) return;
    this.queue.push({ packetId: header.packetId, priority: header.priority, frameHex: bytesToHex(frame), queuedAt: Date.now() });
    if (this.queue.length > this.opts.maxQueueSize) {
      // Evict the oldest frame of the lowest priority present.
      const victim = this.queue.slice().sort((a, b) => b.priority - a.priority || a.queuedAt - b.queuedAt)[0];
      this.queue = this.queue.filter((q) => q !== victim);
    }
    this.persist();
  }

  private persist(): void {
    this.emit('queue', this.queue.length);
    Promise.resolve(this.storage.save(this.queue)).catch((err) => this.emit('error', `Queue persist failed: ${(err as Error).message}`));
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer || this.manualClose) return;
    const base = Math.min(this.opts.reconnectMaxDelayMs, this.opts.reconnectMinDelayMs * 2 ** this.reconnectAttempt);
    const delay = base / 2 + Math.random() * (base / 2);
    this.reconnectAttempt++;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
  }

  private installWindowHandlers(): void {
    if (this.windowHandlersInstalled || typeof window === 'undefined' || !window.addEventListener) return;
    this.windowHandlersInstalled = true;
    window.addEventListener('online', () => {
      if (this.manualClose) return;
      if (!this.ws) {
        this.reconnectAttempt = 0;
        this.connect();
      } else if (this.registered) {
        this.setStatus('ONLINE');
        void this.flush();
      }
    });
    window.addEventListener('offline', () => this.setStatus('OFFLINE'));
  }
}

// ---------------------------------------------------------------- shared instance

let shared: MeshClient | null = null;

/** App-wide singleton (one mesh identity per tab). Options are used only on first call. */
export function getMeshClient(options?: MeshClientOptions): MeshClient {
  if (!shared) {
    if (!options) throw new Error('getMeshClient: options are required on first call');
    shared = new MeshClient(options);
  }
  return shared;
}
