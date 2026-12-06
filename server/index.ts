/**
 * OmniNode Mesh Router: WebSocket hub around the MeshSimulator.
 *
 *   npm run server            (dev, watch mode)
 *   PORT=8080 HOP_DELAY_MS=250 OMNINODE_SERIAL_PORT=COM5 OMNINODE_SERIAL_NODE=GW-SRD npm run server:start
 *
 * Accepts connections on any path (the Vite dev server proxies `/mesh` here, so HTTPS pages
 * can use same-origin `wss://<host>/mesh`). GET /health and GET /topology return JSON.
 */
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { WebSocketServer, WebSocket, type RawData } from 'ws';
import {
  MESH_DEFAULT_PORT,
  parseClientMessage,
  type ClientControlMessage,
  type NodeRole,
  type ServerControlMessage,
} from '../src/network/meshProtocol';
import { MeshSimulator, type SimulatorOptions } from './meshSimulator';
import { startSerialBridge, type SerialBridge } from './serialBridge';
import { COMMAND_CENTER_ID, DEFAULT_PHONE_POSITION } from './warsawTopology';

export interface MeshServerOptions {
  port?: number;
  host?: string;
  simulator?: MeshSimulator;
  simulatorOptions?: SimulatorOptions;
  /** Periodic topology broadcast (airtime gauges); 0 disables. */
  topologyIntervalMs?: number;
  /**
   * Sprawdzanie, czy telefon żyje (ping co tyle ms; brak odpowiedzi do następnego pingu →
   * rozłączenie i węzeł offline). Uśpiony telefon (wygaszony ekran) nie zamyka połączenia sam.
   * 0 wyłącza.
   */
  heartbeatMs?: number;
  serialPort?: string;
  serialNodeId?: string;
  log?: (...args: unknown[]) => void;
}

export interface MeshServer {
  port: number;
  simulator: MeshSimulator;
  close(): Promise<void>;
}

interface Session {
  ws: WebSocket;
  role: NodeRole | null;
  nodeId: string | null;
  /** One-shot origin override set by INJECT_FROM (single-laptop demo). */
  injectFrom: string | null;
  /** Odpowiedział na ostatni ping. */
  alive: boolean;
}

/** Skrzynka telefonu: ile ostatnich doręczeń trzymamy i jak długo (ms). */
const MAILBOX_MAX = 80;
const MAILBOX_MAX_AGE_MS = 6 * 3600_000;

export async function startMeshServer(options: MeshServerOptions = {}): Promise<MeshServer> {
  const log = options.log ?? console.log;
  const sim = options.simulator ?? new MeshSimulator(options.simulatorOptions);
  const sessions = new Set<Session>();

  const httpServer = http.createServer((req, res) => {
    const headers = { 'content-type': 'application/json', 'access-control-allow-origin': '*' };
    if (req.url === '/health') {
      res.writeHead(200, headers).end(JSON.stringify({ ok: true, clients: sessions.size }));
    } else if (req.url === '/topology') {
      res.writeHead(200, headers).end(JSON.stringify(sim.snapshot()));
    } else {
      res.writeHead(404, headers).end(JSON.stringify({ error: 'Use a WebSocket connection' }));
    }
  });
  const wss = new WebSocketServer({ server: httpServer, maxPayload: 64 * 1024 });

  // ------------------------------------------------------------ outbound helpers

  const sendJson = (s: Session, msg: ServerControlMessage) => {
    if (s.ws.readyState === WebSocket.OPEN) s.ws.send(JSON.stringify(msg));
  };
  const broadcastJson = (msg: ServerControlMessage) => {
    const data = JSON.stringify(msg);
    for (const s of sessions) if (s.ws.readyState === WebSocket.OPEN) s.ws.send(data);
  };

  let topologyTimer: NodeJS.Timeout | null = null;
  const scheduleTopologyBroadcast = () => {
    if (topologyTimer) return;
    topologyTimer = setTimeout(() => {
      topologyTimer = null;
      broadcastJson({ type: 'TOPOLOGY_SNAPSHOT', topology: sim.snapshot() });
    }, 100);
  };
  const interval =
    (options.topologyIntervalMs ?? 2000) > 0
      ? setInterval(() => broadcastJson({ type: 'TOPOLOGY_SNAPSHOT', topology: sim.snapshot() }), options.topologyIntervalMs ?? 2000)
      : null;

  const refreshClientCounts = () => {
    const counts = new Map<string, number>();
    for (const s of sessions) if (s.nodeId) counts.set(s.nodeId, (counts.get(s.nodeId) ?? 0) + 1);
    for (const node of sim.snapshot().nodes) sim.setConnectedClients(node.id, counts.get(node.id) ?? 0);
  };

  // ------------------------------------------------------------ simulator → clients

  // Skrzynka prawdziwych telefonów: co dotarło do ich węzła. Po ponownym połączeniu telefon dostaje
  // to jeszcze raz (aplikacja odrzuca duplikaty), więc wiadomość nie ginie, gdy telefon spał.
  const mailbox = new Map<string, Array<{ at: number; msg: ServerControlMessage }>>();
  const offEvent = sim.onEvent((e) => {
    if (e.type === 'TOPOLOGY_CHANGED') scheduleTopologyBroadcast();
    else broadcastJson(e);
    if (e.type === 'PACKET_DELIVERED' && sim.getNode(e.event.nodeId)?.type === 'CITIZEN_PHONE' && !sim.isVirtual(e.event.nodeId)) {
      const box = mailbox.get(e.event.nodeId) ?? [];
      box.push({ at: Date.now(), msg: e });
      while (box.length > MAILBOX_MAX) box.shift();
      mailbox.set(e.event.nodeId, box);
    }
  });
  const replayMailbox = (s: Session, nodeId: string) => {
    const box = (mailbox.get(nodeId) ?? []).filter((m) => Date.now() - m.at < MAILBOX_MAX_AGE_MS);
    mailbox.set(nodeId, box);
    for (const m of box) sendJson(s, m.msg);
  };
  const offDeliver = sim.onDeliver((nodeId, frame) => {
    for (const s of sessions) {
      if (s.nodeId === nodeId && s.ws.readyState === WebSocket.OPEN) s.ws.send(frame, { binary: true });
    }
  });

  // ------------------------------------------------------------ control messages

  const register = (s: Session, msg: Extract<ClientControlMessage, { type: 'REGISTER_NODE' }>) => {
    const previous = s.nodeId;
    let nodeId: string | null = null;

    switch (msg.role) {
      case 'OBSERVER':
        break;
      case 'COMMAND_CENTER': {
        nodeId = msg.nodeId ?? COMMAND_CENTER_ID;
        if (sim.getNode(nodeId)?.type !== 'COMMAND_CENTER') {
          return sendJson(s, { type: 'ERROR', message: `Unknown command center node ${nodeId}` });
        }
        break;
      }
      case 'LORA_GATEWAY': {
        if (!msg.nodeId || sim.getNode(msg.nodeId)?.type !== 'LORA_GATEWAY') {
          return sendJson(s, { type: 'ERROR', message: 'LORA_GATEWAY clients must bind to an existing gateway nodeId' });
        }
        nodeId = msg.nodeId;
        break;
      }
      case 'CITIZEN_PHONE': {
        const existing = msg.nodeId ? sim.getNode(msg.nodeId) : undefined;
        if (existing && existing.type === 'CITIZEN_PHONE' && !sim.isVirtual(existing.id)) {
          // Reconnect of a known phone: keep its identity, update position/label if provided.
          nodeId = existing.id;
          if (msg.label) existing.label = msg.label;
          if (msg.lat !== undefined && msg.lon !== undefined) sim.moveNode(nodeId, msg.lat, msg.lon);
          sim.setNodeOnline(nodeId, true);
        } else {
          // Telefon z aplikacją przypina się pod swoim identyfikatorem (AEG-XXXX-XXXX).
          nodeId = msg.nodeId && !existing && /^(PH-[A-Z0-9-]{1,40}|AEG-[0-9A-F]{4}-[0-9A-F]{4})$/.test(msg.nodeId)
            ? msg.nodeId
            : `PH-${randomBytes(2).toString('hex').toUpperCase()}`;
          const j = DEFAULT_PHONE_POSITION.jitterDeg;
          sim.addNode({
            id: nodeId,
            label: msg.label ?? `Telefon ${nodeId}`,
            type: 'CITIZEN_PHONE',
            lat: msg.lat ?? DEFAULT_PHONE_POSITION.lat + (Math.random() * 2 - 1) * j,
            lon: msg.lon ?? DEFAULT_PHONE_POSITION.lon + (Math.random() * 2 - 1) * j,
          });
        }
        break;
      }
    }

    s.role = msg.role;
    s.nodeId = nodeId;
    if (previous && previous !== nodeId) releasePhone(previous);
    refreshClientCounts();
    sendJson(s, { type: 'REGISTERED', nodeId, role: msg.role });
    sendJson(s, { type: 'TOPOLOGY_SNAPSHOT', topology: sim.snapshot() });
    if (msg.role === 'CITIZEN_PHONE' && nodeId) replayMailbox(s, nodeId);
    log(`[mesh] ${msg.role} registered${nodeId ? ` as ${nodeId}` : ''}`);
  };

  /** A real phone whose last client disconnected goes dark (its battery/app is gone). */
  const releasePhone = (nodeId: string) => {
    const stillBound = [...sessions].some((s) => s.nodeId === nodeId);
    const node = sim.getNode(nodeId);
    if (!stillBound && node?.type === 'CITIZEN_PHONE' && !sim.isVirtual(nodeId)) sim.setNodeOnline(nodeId, false);
  };

  const handleControl = (s: Session, msg: ClientControlMessage) => {
    switch (msg.type) {
      case 'REGISTER_NODE':
        return register(s, msg);
      case 'TOGGLE_NODE_STATUS':
        if (!sim.setNodeOnline(msg.nodeId, msg.online)) return sendJson(s, { type: 'ERROR', message: `Unknown node ${msg.nodeId}` });
        log(`[mesh] node ${msg.nodeId} → ${msg.online ? 'ONLINE' : 'OFFLINE (killed)'}`);
        return;
      case 'MOVE_NODE':
        if (!sim.moveNode(msg.nodeId, msg.lat, msg.lon)) return sendJson(s, { type: 'ERROR', message: `Unknown node ${msg.nodeId}` });
        return;
      case 'TOPOLOGY_SNAPSHOT':
        return sendJson(s, { type: 'TOPOLOGY_SNAPSHOT', topology: sim.snapshot() });
      case 'RESET_SIMULATION':
        sim.reset();
        log('[mesh] simulation reset');
        return;
      case 'INJECT_FROM':
        if (!sim.hasNode(msg.nodeId)) return sendJson(s, { type: 'ERROR', message: `Unknown node ${msg.nodeId}` });
        s.injectFrom = msg.nodeId;
        return;
      case 'SET_SPREADING_FACTOR':
        sim.setSpreadingFactor(msg.sf);
        log(`[mesh] LoRa spreading factor → SF${msg.sf}`);
        return;
      case 'REGISTER_USER':
        sim.registerUser(msg.userId, msg.nodeId, msg.places);
        return;
      case 'RESET_AIRTIME':
        sim.resetAirtime();
        log('[mesh] airtime counters reset');
        return;
    }
  };

  const handleFrame = (s: Session, data: RawData) => {
    const origin = s.injectFrom ?? s.nodeId;
    s.injectFrom = null;
    if (!origin) return sendJson(s, { type: 'ERROR', message: 'Register as a node (REGISTER_NODE) before sending frames' });
    const buf = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer);
    const frame = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength).slice();
    const res = sim.inject(origin, frame);
    if (res.ok) return;
    if (res.reason === 'MALFORMED' || res.reason === 'UNKNOWN_NODE') {
      sendJson(s, { type: 'ERROR', message: `Frame rejected: ${res.reason}${res.detail ? ` (${res.detail})` : ''}` });
    } else if (frame.length >= 10) {
      const packetId = Buffer.from(frame.subarray(2, 10)).toString('hex');
      sendJson(s, { type: 'PACKET_DROPPED', event: { packetId, nodeId: origin, reason: res.reason, timestamp: Date.now() } });
    }
  };

  wss.on('connection', (ws) => {
    const s: Session = { ws, role: null, nodeId: null, injectFrom: null, alive: true };
    sessions.add(s);
    ws.on('pong', () => (s.alive = true));
    ws.on('message', (data, isBinary) => {
      try {
        if (isBinary) return handleFrame(s, data);
        const msg = parseClientMessage(data.toString());
        if (!msg) return sendJson(s, { type: 'ERROR', message: 'Invalid control message' });
        handleControl(s, msg);
      } catch (err) {
        log('[mesh] error handling message', err);
        sendJson(s, { type: 'ERROR', message: 'Internal error' });
      }
    });
    ws.on('close', () => {
      sessions.delete(s);
      if (s.nodeId) releasePhone(s.nodeId);
      refreshClientCounts();
    });
    ws.on('error', (err) => log('[mesh] socket error', err.message));
  });

  // Uśpiony telefon nie odpowiada na ping → zrywamy połączenie, jego węzeł przechodzi w offline,
  // a wiadomości do niego czekają w sieci zamiast „docierać” do martwego telefonu.
  const heartbeatMs = options.heartbeatMs ?? 5000;
  const heartbeat =
    heartbeatMs > 0
      ? setInterval(() => {
          for (const s of sessions) {
            if (!s.alive) {
              log(`[mesh] no heartbeat from ${s.nodeId ?? 'client'} — disconnecting`);
              s.ws.terminate();
              continue;
            }
            s.alive = false;
            try {
              s.ws.ping();
            } catch {
              /* socket already closing */
            }
          }
        }, heartbeatMs)
      : null;

  // ------------------------------------------------------------ optional hardware bridge

  let serial: SerialBridge | null = null;
  if (options.serialPort) {
    serial = await startSerialBridge(sim, { path: options.serialPort, nodeId: options.serialNodeId ?? 'GW-SRD', log });
  }

  await new Promise<void>((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(options.port ?? MESH_DEFAULT_PORT, options.host ?? '0.0.0.0', () => resolve());
  });
  const address = httpServer.address();
  const port = typeof address === 'object' && address ? address.port : options.port ?? MESH_DEFAULT_PORT;

  return {
    port,
    simulator: sim,
    close: async () => {
      if (interval) clearInterval(interval);
      if (heartbeat) clearInterval(heartbeat);
      if (topologyTimer) clearTimeout(topologyTimer);
      offEvent();
      offDeliver();
      await serial?.close();
      for (const s of sessions) s.ws.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    },
  };
}

// ------------------------------------------------------------ CLI entry point

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const env = process.env;
  startMeshServer({
    port: env.PORT ? Number(env.PORT) : MESH_DEFAULT_PORT,
    simulatorOptions: {
      hopDelayMs: env.HOP_DELAY_MS ? Number(env.HOP_DELAY_MS) : 650,
      lora: env.LORA_SF ? { spreadingFactor: Number(env.LORA_SF) } : undefined,
    },
    serialPort: env.OMNINODE_SERIAL_PORT,
    serialNodeId: env.OMNINODE_SERIAL_NODE,
  })
    .then((srv) => {
      console.log(`[mesh] OmniNode router listening on ws://0.0.0.0:${srv.port} (any path, e.g. /mesh)`);
      console.log(`[mesh] seeded nodes: ${srv.simulator.snapshot().nodes.map((n) => n.id).join(', ')}`);
    })
    .catch((err) => {
      console.error('[mesh] failed to start', err);
      process.exit(1);
    });
}
