/**
 * Virtual Ether: hybrid BLE P2P + LoRa 868 MHz mesh with QoS, TTL, dedup,
 * duty-cycle accounting, node failures and Store-and-Forward.
 *
 * Model:
 *  - Zgłoszenia i wiadomości prywatne są TRASOWANE (src/network/routing.ts): Bluetooth tylko do
 *    najbliższej bramy LoRa, dalej szkielet bram do Sztabu albo do miejsc adresata (dom/szkoła/
 *    praca wg pory dnia). Nadaje tylko jeden węzeł na trasie, do jednego następnika. Brak drogi
 *    → węzeł przechowuje paczkę i ponawia trasę po zmianie sieci.
 *  - Alerty i zasoby Sztabu (oraz wiadomości do nieznanych adresatów) są rozgłaszane:
 *    each transmission is a broadcast to all online neighbours in range (flooding).
 *  - A node that receives a new packet_id stores it (seenPackets LRU + held buffer),
 *    delivers it to the clients bound to that node and, if TTL > 0, queues it for
 *    retransmission with TTL - 1. Duplicates are dropped.
 *  - Each node has 4 priority queues; PRIO_0 always goes first. A node transmits one
 *    frame per `hopDelayMs` (radio busy time; also the visual delay per hop).
 *  - LoRa airtime is accounted per node (Semtech formula, PRIO_0 on the 10% sub-band,
 *    the rest on 1%) for information only — a node is never blocked from transmitting.
 *  - When the topology changes (node killed/revived/moved/added), nodes perform a
 *    summary-vector exchange with neighbours (epidemic routing): held packets a neighbour
 *    has not seen yet are re-queued. This is what makes Store-and-Forward work.
 */
import { MsgType, Priority, type MeshNode, type PacketHopEvent } from '../src/shared/contracts';
import { bytesToHex, hexToBytes, parseFrameHeader, validateFrame, withTtl, type FrameHeader } from '../src/network/frameHeader';
import { planRoute, RoutingGraph, type Destination, type Place, type RouteVia } from '../src/network/routing';
import { decodeNodeId } from '../src/protocol/packetCodec';
import { LruSet } from '../src/network/lruSet';
import type {
  DropReason,
  LinkType,
  MeshLink,
  MeshNodeState,
  NodeType,
  PacketDeliveredEvent,
  PacketDroppedEvent,
  PacketStoredEvent,
  TopologySnapshot,
} from '../src/network/meshProtocol';
import { DEFAULT_DUTY_CYCLE, DEFAULT_LORA_PARAMS, loraAirtimeMs, type DutyCycleConfig, type LoraParams } from './airtime';
import { haversineKm } from './geo';
import { WARSAW_SEED_NODES } from './warsawTopology';

export interface Clock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
}

export const realClock: Clock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
};

export const DEFAULT_RANGES_KM = {
  /** CITIZEN_PHONE ↔ CITIZEN_PHONE (BLE / Wi-Fi Direct abstraction). */
  phoneToPhone: 1.5,
  /** CITIZEN_PHONE ↔ LORA_GATEWAY / COMMAND_CENTER. */
  phoneToGateway: 3.0,
  /** LORA_GATEWAY / COMMAND_CENTER ↔ LORA_GATEWAY / COMMAND_CENTER. */
  gatewayToGateway: 4.5,
};

export interface SimulatorOptions {
  clock?: Clock;
  /** Radio busy time per transmission and visual delay per hop. */
  hopDelayMs?: number;
  lora?: Partial<LoraParams>;
  ranges?: Partial<typeof DEFAULT_RANGES_KM>;
  dutyCycle?: Partial<DutyCycleConfig>;
  /** Seed the Warsaw demo topology (default true). */
  seed?: boolean;
  seenCacheSize?: number;
  heldMax?: number;
  /** Held packets older than this are no longer re-flooded. */
  heldMaxAgeMs?: number;
}

export type SimEvent =
  | { type: 'PACKET_HOP'; event: PacketHopEvent; msgType?: number; frameBytes?: number }
  | { type: 'PACKET_DROPPED'; event: PacketDroppedEvent }
  | { type: 'PACKET_STORED'; event: PacketStoredEvent }
  | { type: 'PACKET_DELIVERED'; event: PacketDeliveredEvent }
  | { type: 'ROUTE_INFO'; packetId: string; place?: Place; waitingAt?: string; via?: RouteVia }
  | { type: 'TOPOLOGY_CHANGED' };

export type DeliverListener = (nodeId: string, frame: Uint8Array, header: FrameHeader) => void;

export type InjectResult =
  | { ok: true; packetId: string }
  | { ok: false; reason: DropReason | 'UNKNOWN_NODE'; detail?: string };

export interface AddNodeInput {
  id: string;
  label: string;
  type: NodeType;
  lat: number;
  lon: number;
  online?: boolean;
  virtual?: boolean;
}

interface QueuedTx {
  frame: Uint8Array;
  packetId: string;
  priority: Priority;
  /** TTL the node holds; receivers get ttl - 1. */
  ttl: number;
}

interface HeldPacket {
  frame: Uint8Array;
  packetId: string;
  priority: Priority;
  ttl: number;
  receivedAt: number;
}

interface AirtimeEntry {
  t: number;
  ms: number;
  critical: boolean;
}

interface NodeRuntime {
  node: MeshNode;
  virtual: boolean;
  connectedClients: number;
  seen: LruSet<string>;
  queues: QueuedTx[][];
  held: Map<string, HeldPacket>;
  busyUntil: number;
  pumpScheduled: boolean;
  airtimeLog: AirtimeEntry[];
  /** Trasowane paczki, które ten węzeł trzyma, bo nie ma dla nich drogi (albo czeka na adresata). */
  custody: Set<string>;
}

interface Neighbor {
  id: string;
  linkType: LinkType;
  distanceKm: number;
}

export class MeshSimulator {
  readonly hopDelayMs: number;
  lora: LoraParams;
  readonly ranges: typeof DEFAULT_RANGES_KM;
  readonly duty: DutyCycleConfig;

  private readonly clock: Clock;
  private readonly seenCacheSize: number;
  private readonly heldMax: number;
  private readonly heldMaxAgeMs: number;
  private readonly nodes = new Map<string, NodeRuntime>();
  private readonly eventListeners = new Set<(e: SimEvent) => void>();
  private readonly deliverListeners = new Set<DeliverListener>();
  private linksCache: MeshLink[] | null = null;
  private graphCache: RoutingGraph | null = null;
  /** userId → węzeł, z którego nadaje, i jego miejsca (dom / szkoła / praca). */
  private readonly directory = new Map<string, { nodeId: string; places: Place[] }>();
  /** Bumped on reset so timers scheduled before a reset become no-ops. */
  private epoch = 0;

  constructor(options: SimulatorOptions = {}) {
    this.clock = options.clock ?? realClock;
    this.hopDelayMs = options.hopDelayMs ?? 650;
    this.lora = { ...DEFAULT_LORA_PARAMS, ...options.lora };
    this.ranges = { ...DEFAULT_RANGES_KM, ...options.ranges };
    this.duty = { ...DEFAULT_DUTY_CYCLE, ...options.dutyCycle };
    this.seenCacheSize = options.seenCacheSize ?? 5000;
    this.heldMax = options.heldMax ?? 500;
    this.heldMaxAgeMs = options.heldMaxAgeMs ?? 15 * 60_000;
    if (options.seed !== false) {
      for (const n of WARSAW_SEED_NODES) this.addNode({ ...n, virtual: true });
    }
  }

  // ---------------------------------------------------------------- listeners

  onEvent(listener: (e: SimEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  onDeliver(listener: DeliverListener): () => void {
    this.deliverListeners.add(listener);
    return () => this.deliverListeners.delete(listener);
  }

  private emit(e: SimEvent): void {
    for (const l of this.eventListeners) l(e);
  }

  // ---------------------------------------------------------------- node management

  addNode(input: AddNodeInput): MeshNode {
    if (this.nodes.has(input.id)) throw new Error(`Node ${input.id} already exists`);
    const node: MeshNode = {
      id: input.id,
      label: input.label,
      type: input.type,
      lat: input.lat,
      lon: input.lon,
      online: input.online ?? true,
      airtimeUsedMs: 0,
    };
    this.nodes.set(input.id, {
      node,
      virtual: input.virtual ?? false,
      connectedClients: 0,
      seen: new LruSet(this.seenCacheSize),
      queues: [[], [], [], []],
      held: new Map(),
      busyUntil: 0,
      pumpScheduled: false,
      airtimeLog: [],
      custody: new Set(),
    });
    this.topologyChanged();
    return node;
  }

  removeNode(id: string): boolean {
    const removed = this.nodes.delete(id);
    if (removed) this.topologyChanged();
    return removed;
  }

  getNode(id: string): MeshNode | undefined {
    return this.nodes.get(id)?.node;
  }

  hasNode(id: string): boolean {
    return this.nodes.has(id);
  }

  isVirtual(id: string): boolean {
    return this.nodes.get(id)?.virtual ?? false;
  }

  setConnectedClients(id: string, count: number): void {
    const rt = this.nodes.get(id);
    if (rt) rt.connectedClients = count;
  }

  /** Kill switch. Going offline loses the radio queue (RAM); seen/held survive (flash/IndexedDB). */
  setNodeOnline(id: string, online: boolean): boolean {
    const rt = this.nodes.get(id);
    if (!rt) return false;
    if (rt.node.online === online) return true;
    rt.node.online = online;
    if (!online) {
      rt.queues = [[], [], [], []];
      rt.busyUntil = 0;
    }
    this.topologyChanged();
    return true;
  }

  moveNode(id: string, lat: number, lon: number): boolean {
    const rt = this.nodes.get(id);
    if (!rt) return false;
    rt.node.lat = lat;
    rt.node.lon = lon;
    this.topologyChanged();
    return true;
  }

  /** Clears all packet state and airtime, revives every node. Topology (nodes) is kept. */
  reset(): void {
    this.epoch++;
    for (const rt of this.nodes.values()) {
      rt.node.online = true;
      rt.seen.clear();
      rt.queues = [[], [], [], []];
      rt.held.clear();
      rt.busyUntil = 0;
      rt.pumpScheduled = false;
      rt.airtimeLog = [];
      rt.custody.clear();
    }
    this.topologyChanged();
  }

  /** Changes the LoRa spreading factor of every radio (visualizer SF7–SF12 switch). */
  setSpreadingFactor(sf: number): boolean {
    if (!Number.isInteger(sf) || sf < 7 || sf > 12) return false;
    this.lora = { ...this.lora, spreadingFactor: sf };
    this.emit({ type: 'TOPOLOGY_CHANGED' });
    return true;
  }

  /** Starts a fresh 1-hour duty-cycle window on every node (keeps packets and topology). */
  resetAirtime(): void {
    for (const rt of this.nodes.values()) rt.airtimeLog = [];
    this.emit({ type: 'TOPOLOGY_CHANGED' });
  }

  // ---------------------------------------------------------------- topology

  private linkBetween(a: MeshNode, b: MeshNode): Neighbor | null {
    const d = haversineKm(a.lat, a.lon, b.lat, b.lon);
    const aPhone = a.type === 'CITIZEN_PHONE';
    const bPhone = b.type === 'CITIZEN_PHONE';
    if (aPhone && bPhone) {
      return d <= this.ranges.phoneToPhone ? { id: b.id, linkType: 'BLE_P2P', distanceKm: d } : null;
    }
    const range = aPhone || bPhone ? this.ranges.phoneToGateway : this.ranges.gatewayToGateway;
    return d <= range ? { id: b.id, linkType: 'LORA_868MHZ', distanceKm: d } : null;
  }

  /** Online neighbours of an online node. */
  neighborsOf(id: string): Neighbor[] {
    const rt = this.nodes.get(id);
    if (!rt || !rt.node.online) return [];
    const out: Neighbor[] = [];
    for (const other of this.nodes.values()) {
      if (other === rt || !other.node.online) continue;
      const link = this.linkBetween(rt.node, other.node);
      if (link) out.push(link);
    }
    return out;
  }

  /** Links between online nodes (for the visualizer). */
  getLinks(): MeshLink[] {
    if (this.linksCache) return this.linksCache;
    const list = [...this.nodes.values()].filter((r) => r.node.online).map((r) => r.node);
    const links: MeshLink[] = [];
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const link = this.linkBetween(list[i], list[j]);
        if (link) {
          links.push({
            source: list[i].id,
            target: list[j].id,
            linkType: link.linkType,
            distanceKm: Math.round(link.distanceKm * 100) / 100,
          });
        }
      }
    }
    this.linksCache = links;
    return links;
  }

  snapshot(): TopologySnapshot {
    const now = this.clock.now();
    const nodes: MeshNodeState[] = [...this.nodes.values()].map((rt) => {
      const used = Math.round(this.airtimeUsed(rt, false, now));
      rt.node.airtimeUsedMs = used;
      return {
        ...rt.node,
        airtimeUsedMs: used,
        airtimeBudgetMs: this.duty.standardBudgetMs,
        airtimeCriticalUsedMs: Math.round(this.airtimeUsed(rt, true, now)),
        airtimeCriticalBudgetMs: this.duty.criticalBudgetMs,
        queueDepth: rt.queues.reduce((n, q) => n + q.length, 0),
        heldPackets: rt.held.size,
        virtual: rt.virtual,
        connectedClients: rt.connectedClients,
      };
    });
    return {
      nodes,
      links: this.getLinks(),
      generatedAt: now,
      radio: {
        spreadingFactor: this.lora.spreadingFactor,
        bandwidthHz: this.lora.bandwidthHz,
        hopDelayMs: this.hopDelayMs,
      },
    };
  }

  private topologyChanged(): void {
    this.linksCache = null;
    this.graphCache = null;
    this.emit({ type: 'TOPOLOGY_CHANGED' });
    this.summaryVectorExchange();
  }

  /** Epidemic routing: re-queue held packets that some online neighbour has not seen yet. */
  private summaryVectorExchange(): void {
    const now = this.clock.now();
    for (const rt of this.nodes.values()) {
      if (!rt.node.online || rt.held.size === 0) continue;
      const neighbors = this.neighborsOf(rt.node.id);
      if (neighbors.length === 0 && rt.custody.size === 0) continue;
      let queuedAny = false;
      for (const held of rt.held.values()) {
        if (held.ttl <= 0 || now - held.receivedAt > this.heldMaxAgeMs) continue;
        if (this.isQueued(rt, held.packetId)) continue;
        if (this.destinationOf(parseFrameHeader(held.frame))) {
          // trasowana: ponawia tylko węzeł, który ją przechowuje — bez rozsyłania do sąsiadów
          if (rt.custody.has(held.packetId)) {
            rt.queues[held.priority].push({ frame: held.frame, packetId: held.packetId, priority: held.priority, ttl: held.ttl });
            queuedAny = true;
          }
          continue;
        }
        const someoneMissing = neighbors.some((n) => !this.nodes.get(n.id)!.seen.has(held.packetId));
        if (someoneMissing) {
          rt.queues[held.priority].push({ frame: held.frame, packetId: held.packetId, priority: held.priority, ttl: held.ttl });
          queuedAny = true;
        }
      }
      if (queuedAny) this.pump(rt);
    }
  }

  // ---------------------------------------------------------------- routing

  /** Rejestruje miejsca użytkownika; wiadomości czekające na niego dostają nową szansę. */
  registerUser(userId: string, nodeId: string, places: Place[]): void {
    this.directory.set(userId.trim().toUpperCase(), { nodeId, places });
    this.summaryVectorExchange();
  }

  private graph(): RoutingGraph {
    if (!this.graphCache) {
      const nodes = [...this.nodes.values()].map((r) => r.node);
      const links = this.getLinks().map((l) => ({ a: l.source, b: l.target, type: l.linkType }));
      this.graphCache = new RoutingGraph(nodes, links);
    }
    return this.graphCache;
  }

  /**
   * Cel trasowanej paczki; `null` = rozgłaszanie (alerty, zasoby, nieznany adresat, brak Sztabu).
   *  - zgłoszenie → Sztab,
   *  - wiadomość / potwierdzenie → zarejestrowany użytkownik (jego węzeł + miejsca) albo węzeł
   *    o tym samym identyfikatorze (jego pozycja traktowana jak dom).
   */
  private destinationOf(h: FrameHeader): Destination | null {
    if (h.type === MsgType.HAZARD_REPORT) {
      for (const rt of this.nodes.values()) if (rt.node.type === 'COMMAND_CENTER') return { kind: 'node', nodeId: rt.node.id };
      return null;
    }
    if (h.type !== MsgType.P2P_DM && h.type !== MsgType.ACK) return null;
    let target: string;
    try {
      target = decodeNodeId(hexToBytes(h.targetHex));
    } catch {
      return null;
    }
    const user = this.directory.get(target.toUpperCase());
    if (user) return { kind: 'user', nodeId: user.nodeId, places: user.places };
    const node = this.nodes.get(target)?.node;
    if (node) return { kind: 'user', nodeId: node.id, places: [{ kind: 'home', label: node.label, lat: node.lat, lon: node.lon }] };
    return null;
  }

  // ---------------------------------------------------------------- packets

  /** A client (bound to `nodeId`) originates a frame. */
  inject(nodeId: string, frame: Uint8Array): InjectResult {
    const rt = this.nodes.get(nodeId);
    if (!rt) return { ok: false, reason: 'UNKNOWN_NODE' };
    const v = validateFrame(frame);
    if (!v.ok) return { ok: false, reason: 'MALFORMED', detail: v.reason };
    const h = v.header;
    if (!rt.node.online) return { ok: false, reason: 'NODE_OFFLINE' };
    if (rt.seen.has(h.packetId)) return { ok: false, reason: 'DUPLICATE' };
    if (h.ttl <= 0) return { ok: false, reason: 'TTL_EXHAUSTED' };
    const copy = frame.slice();
    rt.seen.add(h.packetId);
    this.hold(rt, copy, h);
    this.enqueue(rt, copy, h);
    this.pump(rt);
    return { ok: true, packetId: h.packetId };
  }

  private hold(rt: NodeRuntime, frame: Uint8Array, h: FrameHeader): void {
    rt.held.delete(h.packetId);
    rt.held.set(h.packetId, { frame, packetId: h.packetId, priority: h.priority, ttl: h.ttl, receivedAt: this.clock.now() });
    while (rt.held.size > this.heldMax) {
      rt.held.delete(rt.held.keys().next().value as string);
    }
  }

  private isQueued(rt: NodeRuntime, packetId: string): boolean {
    return rt.queues.some((q) => q.some((tx) => tx.packetId === packetId));
  }

  private enqueue(rt: NodeRuntime, frame: Uint8Array, h: FrameHeader): void {
    if (this.isQueued(rt, h.packetId)) return;
    rt.queues[h.priority].push({ frame, packetId: h.packetId, priority: h.priority, ttl: h.ttl });
  }

  private dequeue(rt: NodeRuntime): QueuedTx | undefined {
    for (const q of rt.queues) {
      if (q.length) return q.shift();
    }
    return undefined;
  }

  private pump(rt: NodeRuntime): void {
    const epoch = this.epoch;
    while (rt.node.online) {
      const now = this.clock.now();
      if (rt.busyUntil > now) {
        if (!rt.pumpScheduled) {
          rt.pumpScheduled = true;
          this.clock.setTimeout(() => {
            if (epoch !== this.epoch || this.nodes.get(rt.node.id) !== rt) return;
            rt.pumpScheduled = false;
            this.pump(rt);
          }, rt.busyUntil - now);
        }
        return;
      }
      const tx = this.dequeue(rt);
      if (!tx) return;
      this.transmit(rt, tx);
    }
  }

  private airtimeUsed(rt: NodeRuntime, critical: boolean, now: number): number {
    const from = now - this.duty.windowMs;
    rt.airtimeLog = rt.airtimeLog.filter((e) => e.t > from);
    return rt.airtimeLog.reduce((sum, e) => (e.critical === critical ? sum + e.ms : sum), 0);
  }

  private transmit(rt: NodeRuntime, tx: QueuedTx): void {
    const dest = this.destinationOf(parseFrameHeader(tx.frame));
    if (dest) return this.transmitRouted(rt, tx, dest);
    const now = this.clock.now();
    const id = rt.node.id;
    const neighbors = this.neighborsOf(id);
    if (neighbors.length === 0) {
      // Nobody in range: the packet stays in `held` and goes out on the next topology change.
      this.emit({ type: 'PACKET_STORED', event: { packetId: tx.packetId, nodeId: id, timestamp: now } });
      return;
    }

    // Protokół wysyłania: brak limitu nadawania na węzeł — duty-cycle nie blokuje transmisji.
    // Czas radiowy LoRa jest nadal zliczany (snapshot), ale tylko informacyjnie.
    const receivers = neighbors;
    if (neighbors.some((n) => n.linkType === 'LORA_868MHZ')) {
      const critical = tx.priority === Priority.CRITICAL;
      rt.airtimeLog.push({ t: now, ms: loraAirtimeMs(tx.frame.length, this.lora), critical });
    }

    const ttlOut = tx.ttl - 1;
    const out = withTtl(tx.frame, ttlOut);
    rt.busyUntil = now + this.hopDelayMs;
    const epoch = this.epoch;
    for (const r of receivers) {
      this.emit({
        type: 'PACKET_HOP',
        msgType: tx.frame[0] >> 4,
        frameBytes: tx.frame.length,
        event: {
          packetId: tx.packetId,
          fromNodeId: id,
          toNodeId: r.id,
          ttlRemaining: ttlOut,
          priority: tx.priority,
          linkType: r.linkType,
          timestamp: now,
        },
      });
      this.clock.setTimeout(() => {
        if (epoch === this.epoch) this.receive(r.id, out);
      }, this.hopDelayMs);
    }
  }

  /** Trasowana paczka: jeden przeskok do następnego węzła na trasie (albo przechowanie). */
  private transmitRouted(rt: NodeRuntime, tx: QueuedTx, dest: Destination): void {
    const now = this.clock.now();
    const id = rt.node.id;
    const plan = planRoute(this.graph(), id, dest, new Date(now));
    if (plan?.place || plan?.via) this.emit({ type: 'ROUTE_INFO', packetId: tx.packetId, place: plan.place, via: plan.via });
    if (!plan || plan.path.length < 2) {
      // Brak drogi albo to brama, w której paczka czeka na adresata: ponowienie po zmianie sieci.
      if (!rt.custody.has(tx.packetId)) {
        rt.custody.add(tx.packetId);
        if (plan?.waits) this.emit({ type: 'ROUTE_INFO', packetId: tx.packetId, place: plan.place, waitingAt: id });
        this.emit({ type: 'PACKET_STORED', event: { packetId: tx.packetId, nodeId: id, timestamp: now } });
      }
      return;
    }
    rt.custody.delete(tx.packetId);
    const next = plan.path[1];
    const linkType = this.neighborsOf(id).find((n) => n.id === next)?.linkType ?? 'LORA_868MHZ';
    if (linkType === 'LORA_868MHZ') {
      rt.airtimeLog.push({ t: now, ms: loraAirtimeMs(tx.frame.length, this.lora), critical: tx.priority === Priority.CRITICAL });
    }
    const ttlOut = tx.ttl - 1;
    const out = withTtl(tx.frame, ttlOut);
    rt.busyUntil = now + this.hopDelayMs;
    this.emit({
      type: 'PACKET_HOP',
      msgType: tx.frame[0] >> 4,
      frameBytes: tx.frame.length,
      event: { packetId: tx.packetId, fromNodeId: id, toNodeId: next, ttlRemaining: ttlOut, priority: tx.priority, linkType, timestamp: now },
    });
    const epoch = this.epoch;
    this.clock.setTimeout(() => {
      if (epoch !== this.epoch) return;
      const target = this.nodes.get(next);
      if (target && !target.node.online) {
        // następnik padł w trakcie — paczka zostaje u nadawcy i szuka innej drogi
        this.emit({ type: 'PACKET_DROPPED', event: { packetId: tx.packetId, nodeId: next, reason: 'NODE_OFFLINE', timestamp: this.clock.now() } });
        if (rt.node.online) {
          this.enqueue(rt, tx.frame, { ...parseFrameHeader(tx.frame), ttl: tx.ttl });
          this.pump(rt);
        }
        return;
      }
      this.receive(next, out);
    }, this.hopDelayMs);
  }

  private receive(nodeId: string, frame: Uint8Array): void {
    const rt = this.nodes.get(nodeId);
    if (!rt) return;
    const h = parseFrameHeader(frame);
    const now = this.clock.now();
    const drop = (reason: DropReason) =>
      this.emit({ type: 'PACKET_DROPPED', event: { packetId: h.packetId, nodeId, reason, timestamp: now } });

    if (!rt.node.online) return drop('NODE_OFFLINE');
    const dest = this.destinationOf(h);
    if (dest) {
      // Unicast: węzeł dostaje paczkę, bo jest na trasie — nie ma tu „duplikatów” do odrzucenia.
      if (!rt.seen.has(h.packetId)) {
        rt.seen.add(h.packetId);
        this.hold(rt, frame, h);
        this.emit({
          type: 'PACKET_DELIVERED',
          event: { packetId: h.packetId, nodeId, ttlRemaining: h.ttl, priority: h.priority, timestamp: now, msgType: h.type, frameHex: bytesToHex(frame) },
        });
        for (const l of this.deliverListeners) l(nodeId, frame, h);
      }
      if (dest.nodeId === nodeId) return;
      if (h.ttl <= 0) return drop('TTL_EXHAUSTED');
      this.enqueue(rt, frame, h);
      this.pump(rt);
      return;
    }
    if (rt.seen.has(h.packetId)) return drop('DUPLICATE');

    rt.seen.add(h.packetId);
    this.hold(rt, frame, h);
    this.emit({
      type: 'PACKET_DELIVERED',
      event: {
        packetId: h.packetId,
        nodeId,
        ttlRemaining: h.ttl,
        priority: h.priority,
        timestamp: now,
        msgType: h.type,
        frameHex: bytesToHex(frame),
      },
    });
    for (const l of this.deliverListeners) l(nodeId, frame, h);

    if (h.ttl <= 0) return drop('TTL_EXHAUSTED');
    this.enqueue(rt, frame, h);
    this.pump(rt);
  }
}
