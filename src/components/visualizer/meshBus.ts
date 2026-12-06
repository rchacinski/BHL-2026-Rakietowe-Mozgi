// Mesh Bus — single source of truth for the Command Center + Visualizer UI.
//
// Two interchangeable backends:
//   • LOCAL_SIM  — an in-browser LoRa/BLE mesh simulator (flooding + TTL + seen-cache dedup +
//                  4-level QoS queues + ETSI duty-cycle accounting + store-and-forward). Lets the
//                  demo run on a single laptop with zero network.
//   • REMOTE_WS  — Agent 2's mesh router (`server/index.ts`, ws://<host>:8080). Binary frames =
//                  OMNI-BIN-v1 packets; JSON = control events (see INTEGRATION.md).
// The UI never cares which one is active.

import { useSyncExternalStore } from 'react';
import {
  type DecodedPacket,
  type MeshNode,
  MsgType,
  type PacketHopEvent,
  Priority,
} from '../../shared/contracts';
import { DEFAULT_TTL as PROTOCOL_DEFAULT_TTL, MAX_PAYLOAD_LEN, isSignedType } from '../../shared/protocolLimits';
import { codec, signer } from '../shell/integrations';
import { COMMAND_CENTER_ID, DEMO_NODES, LINK_RULES } from './demoTopology';
import { BROADCAST_ID, makePacketId, truncateUtf8 } from './frameCodec';
import { haversineMeters } from './geo';
import { DUTY_WINDOW_MS, loraTimeOnAirMs, type SpreadingFactor } from './loraAirtime';
import { type Destination, type Place, planRoute, RoutingGraph, type RouteVia } from '../../network/routing';

export const HOP_MS = 650;
/** Zwolnione tempo (scenariusz „pojedyncza paczka przez miasto”). */
export const SLOW_HOP_MS = 1100;
/** „Mój telefon” w symulatorze w przeglądarce (Wierzbno). */
const DEFAULT_MY_NODE = 'AEG-C0DE-5A11';
export const DEFAULT_TTL = PROTOCOL_DEFAULT_TTL;
const SEEN_CAP = 5_000;
/** Wiadomości trasowane (do Sztabu / do osoby) mogą mieć więcej przeskoków niż rozgłoszenie. */
export const ROUTED_TTL = 15;

/** Rozgłaszane do wszystkich: alerty i zasoby Sztabu. Reszta jest trasowana. */
export const isBroadcastType = (t: MsgType) => t === MsgType.GLOBAL_ALERT || t === MsgType.RESOURCE_UPDATE;

export interface UserEntry {
  /** Węzeł (telefon) użytkownika w symulacji. */
  nodeId: string;
  places: Place[];
}

export type LinkType = PacketHopEvent['linkType'];
export type BackendKind = 'LOCAL_SIM' | 'REMOTE_WS';

export interface MeshFrame {
  packet: DecodedPacket;
  auth?: Uint8Array;
  bytes: Uint8Array;
}

export interface MeshLink {
  a: string;
  b: string;
  type: LinkType;
  distanceM: number;
}

export interface VisualHop extends PacketHopEvent {
  key: number;
  startedAt: number;
  durationMs: number;
  msgType?: MsgType;
  duplicate: boolean;
}

export interface Delivery {
  frame: MeshFrame;
  nodeId: string;
  receivedAt: number;
  hopCount: number;
  verified?: boolean;
}

export interface LogEntry {
  id: number;
  t: number;
  level: 'info' | 'ok' | 'warn' | 'crit';
  text: string;
}

export interface MeshStats {
  originated: number;
  hops: number;
  delivered: number;
  duplicatesDropped: number;
  ttlExpired: number;
  dutyHolds: number;
  storeAndForwardHolds: number;
  lostToDeadNodes: number;
  bytesOnAir: number;
}

/** Przebieg ostatniego zdarzenia (jednej wysłanej paczki) — panel „Jak to przebiegło”. */
export interface PacketTrace {
  packetId: string;
  type: MsgType;
  originNodeId: string;
  /** Węzeł, do którego rysujemy trasę: Sztab (zgłoszenia), adresat (DM), telefon obywatela (alerty). */
  targetNodeId: string | null;
  /** Alert wysłany z telefonu, podszywający się pod Sztab. */
  attack: boolean;
  startedAt: number;
  frameBytes: number;
  /** Ile urządzeń dostało paczkę (pierwsze dotarcie, bez nadawcy). */
  reached: number;
  /** Ile kopii odrzucono, bo węzeł już miał tę paczkę. */
  duplicates: number;
  lastArrivalAt: number | null;
  targetReachedAt: number | null;
  targetHops: number | null;
  /** Rozgłoszenie do wszystkich (alert) zamiast trasy do jednego celu. */
  broadcast: boolean;
  /** Miejsce adresata (dom/szkoła/praca), do którego poprowadzono wiadomość. */
  place?: Place;
  /** Brama, w której paczka czeka na adresata. */
  waitingAt?: string;
  /** Skąd sieć wiedziała, gdzie szukać adresata. */
  via?: RouteVia;
}

/** Ten telefon jako osobny węzeł w sieci (tryb wielu telefonów — router serwerowy). */
export interface DeviceInfo {
  id: string;
  label: string;
  lat: number;
  lon: number;
}

export interface MeshState {
  backend: BackendKind;
  backendStatus: 'CONNECTING' | 'ONLINE' | 'OFFLINE';
  backendUrl?: string;
  nodes: MeshNode[];
  links: MeshLink[];
  hops: VisualHop[];
  log: LogEntry[];
  stats: MeshStats;
  ccInbox: Delivery[];
  deliveries: Record<string, Delivery[]>;
  recentFrames: MeshFrame[];
  queueDepth: Record<string, number[]>;
  /** packetId → (nodeId → parent nodeId) for the first (non-duplicate) arrival at each node */
  routeTree: Record<string, Record<string, string>>;
  sf: SpreadingFactor;
  myNodeId: string;
  trace: PacketTrace | null;
  slowMotion: boolean;
}

const emptyStats = (): MeshStats => ({
  originated: 0,
  hops: 0,
  delivered: 0,
  duplicatesDropped: 0,
  ttlExpired: 0,
  dutyHolds: 0,
  storeAndForwardHolds: 0,
  lostToDeadNodes: 0,
  bytesOnAir: 0,
});

/* ---------------------------------------------------------------- topology */

export function linkTypeFor(a: MeshNode, b: MeshNode): LinkType | null {
  const d = haversineMeters(a.lat, a.lon, b.lat, b.lon);
  const phones = [a, b].filter((x) => x.type === 'CITIZEN_PHONE').length;
  if (phones === 2) return d <= LINK_RULES.phoneToPhoneBle ? 'BLE_P2P' : null;
  if (phones === 1) return d <= LINK_RULES.phoneToGateway ? 'LORA_868MHZ' : null;
  return d <= LINK_RULES.loraBackbone ? 'LORA_868MHZ' : null;
}

/** Links between ONLINE nodes, using the link-budget rules shared with Agent 2. */
export function computeLinks(nodes: MeshNode[]): MeshLink[] {
  const out: MeshLink[] = [];
  const live = nodes.filter((n) => n.online);
  for (let i = 0; i < live.length; i++) {
    for (let j = i + 1; j < live.length; j++) {
      const type = linkTypeFor(live[i], live[j]);
      if (type) {
        out.push({
          a: live[i].id,
          b: live[j].id,
          type,
          distanceM: haversineMeters(live[i].lat, live[i].lon, live[j].lat, live[j].lon),
        });
      }
    }
  }
  return out;
}

/* ----------------------------------------------------------------- backends */

interface BackendCallbacks {
  status(s: MeshState['backendStatus']): void;
  topology(nodes: MeshNode[]): void;
  hop(e: PacketHopEvent, msgType?: MsgType): void;
  deliver(nodeId: string, frame: MeshFrame, ttlAtArrival: number): void;
  log(level: LogEntry['level'], text: string): void;
  stat(k: keyof MeshStats, n?: number): void;
  queues(depth: Record<string, number[]>): void;
  /** Router reports its current spreading factor (remote mode). */
  sf?(sf: SpreadingFactor): void;
  /** Katalog użytkowników: zarejestrowane miejsca (dom/szkoła/praca) i telefon. */
  lookupUser(userId: string): UserEntry | undefined;
  /** Informacja o wyborze trasy (do panelu „Przebieg”). */
  routeInfo(packetId: string, info: { place?: Place; waitingAt?: string; delivered?: boolean; via?: RouteVia }): void;
  /** Urządzenie tej karty (telefon obywatela) — router tworzy dla niego własny węzeł. */
  device(): DeviceInfo | null;
  /** Router potwierdził, do którego węzła przypiął to połączenie. */
  registered?(nodeId: string | null, role: string): void;
}

interface MeshBackend {
  kind: BackendKind;
  url?: string;
  start(cb: BackendCallbacks): void;
  stop(): void;
  inject(frame: MeshFrame, originNodeId: string): void;
  setNodeOnline(id: string, online: boolean): void;
  moveNode(id: string, lat: number, lon: number): void;
  setSf(sf: SpreadingFactor): void;
  resetAirtime(): void;
  setHopMs?(ms: number): void;
  /** Router serwerowy musi znać miejsca użytkowników, żeby trasować do nich wiadomości. */
  registerUser?(userId: string, entry: UserEntry): void;
  /** Przypnij połączenie do węzła tego telefonu (albo z powrotem do Sztabu). */
  bindDevice?(): void;
}

interface QueueItem {
  frame: MeshFrame;
  ttl: number;
  from: string | null;
  /** Trasowana: dokąd ma trafić (brak = rozgłoszenie do wszystkich). */
  dest?: Destination;
  /** Zaplanowana trasa: route[0] = bieżący węzeł. */
  route?: string[];
}

class LocalSimBackend implements MeshBackend {
  kind = 'LOCAL_SIM' as const;
  private nodes: MeshNode[] = DEMO_NODES.map((n) => ({ ...n }));
  private adj = new Map<string, MeshLink[]>();
  private queues = new Map<string, QueueItem[][]>();
  private seen = new Map<string, Set<string>>();
  private air = new Map<string, Array<{ t: number; ms: number }>>();
  private inFlight: Array<{ arriveAt: number; to: string; item: QueueItem }> = [];
  private holdLogged = new Set<string>();
  private graph = new RoutingGraph([], []);
  private topoVersion = 0;
  /** Paczki czekające (brak drogi / adresata nie ma w pobliżu) — ponawiane po zmianie sieci. */
  private held: Array<{ nodeId: string; item: QueueItem; version: number }> = [];
  private timer: number | undefined;
  private sf: SpreadingFactor = 9;
  private hopMs = HOP_MS;
  private cb!: BackendCallbacks;

  start(cb: BackendCallbacks) {
    this.cb = cb;
    cb.status('ONLINE');
    this.relink();
    this.timer = window.setInterval(() => this.tick(), this.hopMs);
    const gw = this.nodes.filter((n) => n.type === 'LORA_GATEWAY').length;
    const ph = this.nodes.filter((n) => n.type === 'CITIZEN_PHONE').length;
    cb.log('ok', `Symulator gotowy: ${gw} bram LoRa, ${ph} ${ph % 10 >= 2 && ph % 10 <= 4 && (ph % 100 < 12 || ph % 100 > 14) ? 'telefony' : 'telefonów'} i Sztab`);
  }

  setHopMs(ms: number) {
    this.hopMs = ms;
    window.clearInterval(this.timer);
    this.timer = window.setInterval(() => this.tick(), ms);
  }

  stop() {
    window.clearInterval(this.timer);
  }

  private node(id: string) {
    return this.nodes.find((n) => n.id === id);
  }

  private relink() {
    this.adj.clear();
    const links = computeLinks(this.nodes);
    this.graph = new RoutingGraph(this.nodes, links);
    this.topoVersion++;
    for (const l of links) {
      (this.adj.get(l.a) ?? this.adj.set(l.a, []).get(l.a)!).push(l);
      (this.adj.get(l.b) ?? this.adj.set(l.b, []).get(l.b)!).push(l);
    }
    this.cb.topology(this.nodes.map((n) => ({ ...n })));
  }

  private markSeen(nodeId: string, packetId: string): boolean {
    let s = this.seen.get(nodeId);
    if (!s) this.seen.set(nodeId, (s = new Set()));
    if (s.has(packetId)) return false;
    s.add(packetId);
    if (s.size > SEEN_CAP) s.delete(s.values().next().value as string); // LRU-ish eviction
    return true;
  }

  private enqueue(nodeId: string, item: QueueItem) {
    let q = this.queues.get(nodeId);
    if (!q) this.queues.set(nodeId, (q = [[], [], [], []]));
    q[item.frame.packet.priority].push(item);
  }

  private airUsed(nodeId: string, now: number) {
    const log = (this.air.get(nodeId) ?? []).filter((e) => now - e.t < DUTY_WINDOW_MS);
    this.air.set(nodeId, log);
    return log.reduce((s, e) => s + e.ms, 0);
  }

  inject(frame: MeshFrame, originNodeId: string) {
    const origin = this.node(originNodeId);
    if (!origin) return;
    this.markSeen(originNodeId, frame.packet.packetId);
    this.cb.deliver(originNodeId, frame, frame.packet.ttl);
    this.enqueue(originNodeId, { frame, ttl: frame.packet.ttl, from: null, dest: this.destinationOf(frame) });
    this.cb.stat('originated');
    if (!origin.online) this.cb.log('warn', `${origin.label} nie działa — wiadomość czeka w pamięci telefonu`);
  }

  /** Dokąd trasować: zgłoszenia → Sztab, wiadomości/potwierdzenia → osoba wg jej miejsc. */
  private destinationOf(frame: MeshFrame): Destination | undefined {
    const p = frame.packet;
    if (isBroadcastType(p.type)) return undefined;
    if (p.type === MsgType.HAZARD_REPORT) return { kind: 'node', nodeId: COMMAND_CENTER_ID };
    const user = this.cb.lookupUser(p.targetId);
    if (user) return { kind: 'user', nodeId: user.nodeId, places: user.places };
    const node = this.node(p.targetId); // telefon symulacji bez rejestracji: jego pozycja jako „dom”
    if (node) return { kind: 'user', nodeId: node.id, places: [{ kind: 'home', label: node.label, lat: node.lat, lon: node.lon }] };
    return { kind: 'user', nodeId: null, places: [] };
  }

  private isDestination(nodeId: string, item: QueueItem) {
    return !!item.dest && item.dest.nodeId === nodeId;
  }

  private receiveRouted(to: string, item: QueueItem) {
    const node = this.node(to);
    const id = item.frame.packet.packetId;
    if (!node?.online) {
      this.cb.stat('lostToDeadNodes');
      // nadawca nie dostał potwierdzenia łącza — paczka wraca do poprzedniego węzła i szuka innej drogi
      if (item.from) this.enqueue(item.from, { ...item, route: undefined, ttl: item.ttl + 1 });
      return;
    }
    const first = this.markSeen(to, id);
    if (this.isDestination(to, item)) {
      if (!first) return this.cb.stat('duplicatesDropped');
      this.cb.deliver(to, item.frame, item.ttl);
      this.cb.routeInfo(id, { delivered: true });
      return;
    }
    if (first) this.cb.deliver(to, item.frame, item.ttl);
    if (item.ttl <= 0) {
      this.cb.stat('ttlExpired');
      return;
    }
    this.enqueue(to, { ...item, route: item.route?.[0] === to ? item.route : undefined });
  }

  /** Węzeł trzyma paczkę (Store & Forward); spróbuje ponownie po zmianie sieci. */
  private hold(node: MeshNode, item: QueueItem, text: string) {
    this.held.push({ nodeId: node.id, item, version: this.topoVersion });
    const key = `${node.id}:${item.frame.packet.packetId}`;
    if (!this.holdLogged.has(key)) {
      this.holdLogged.add(key);
      this.cb.stat('storeAndForwardHolds');
      this.cb.log('warn', text);
    }
  }

  private retryHeld() {
    if (!this.held.length) return;
    const keep: typeof this.held = [];
    for (const h of this.held) {
      if (h.version === this.topoVersion || !this.node(h.nodeId)?.online) keep.push(h);
      else this.enqueue(h.nodeId, { ...h.item, route: undefined });
    }
    this.held = keep;
  }

  /** Jeden krok paczki trasowanej: zaplanuj (lub popraw) trasę i wyślij do następnego węzła. */
  private sendRouted(node: MeshNode, item: QueueItem, now: number) {
    const id = item.frame.packet.packetId;
    let route = item.route;
    const nextOk = route && route[0] === node.id && route.length > 1 && (this.adj.get(node.id) ?? []).some((l) => (l.a === node.id ? l.b : l.a) === route![1]);
    if (!nextOk) {
      const plan = planRoute(this.graph, node.id, item.dest!);
      if (!plan) {
        this.hold(node, item, `${node.label} nie ma drogi do żadnej bramy LoRa — przechowuje wiadomość (Store & Forward)`);
        return;
      }
      if (item.from === null || plan.place || plan.via) this.cb.routeInfo(id, { place: plan.place, via: plan.via });
      if (plan.path.length === 1) {
        if (plan.waits) {
          this.cb.routeInfo(id, { waitingAt: node.id });
          this.hold(node, item, `Adresata nie ma w pobliżu jego miejsc — ${labelOf(node.id)} przechowuje wiadomość, aż się pojawi`);
        }
        return;
      }
      route = plan.path;
    }
    const next = route![1];
    const link = (this.adj.get(node.id) ?? []).find((l) => (l.a === node.id ? l.b : l.a) === next)!;
    if (link.type === 'LORA_868MHZ') {
      const toa = loraTimeOnAirMs(item.frame.bytes.length, { sf: this.sf });
      this.airUsed(node.id, now);
      this.air.get(node.id)!.push({ t: now, ms: toa });
    }
    const ttlRemaining = item.ttl - 1;
    this.cb.hop(
      { packetId: id, fromNodeId: node.id, toNodeId: next, ttlRemaining, priority: item.frame.packet.priority, linkType: link.type, timestamp: Date.now() },
      item.frame.packet.type,
    );
    this.inFlight.push({ arriveAt: now + this.hopMs - 20, to: next, item: { ...item, ttl: ttlRemaining, from: node.id, route: route!.slice(1) } });
    this.cb.stat('hops');
    this.cb.stat('bytesOnAir', item.frame.bytes.length);
  }

  private receive(to: string, item: QueueItem) {
    if (item.dest) return this.receiveRouted(to, item);
    const node = this.node(to);
    const id = item.frame.packet.packetId;
    if (!node?.online) {
      this.cb.stat('lostToDeadNodes');
      return;
    }
    if (!this.markSeen(to, id)) {
      this.cb.stat('duplicatesDropped');
      return;
    }
    this.cb.deliver(to, item.frame, item.ttl);
    if (item.ttl <= 0) {
      this.cb.stat('ttlExpired');
      return;
    }
    this.enqueue(to, item);
  }

  private tick() {
    const now = performance.now();

    const arriving = this.inFlight.filter((f) => f.arriveAt <= now);
    this.inFlight = this.inFlight.filter((f) => f.arriveAt > now);
    for (const f of arriving) this.receive(f.to, f.item);
    this.retryHeld();

    let airChanged = false;
    for (const node of this.nodes) {
      const q = this.queues.get(node.id);
      if (!node.online || !q) continue;
      const prio = q.findIndex((lvl) => lvl.length > 0);
      if (prio < 0) continue;
      const item = q[prio][0];
      if (item.dest) {
        q[prio].shift();
        this.sendRouted(node, item, now);
        airChanged = true;
        continue;
      }
      const allLinks = (this.adj.get(node.id) ?? []).filter((l) => this.node(l.a === node.id ? l.b : l.a)?.online);
      const targets = allLinks.filter((l) => (l.a === node.id ? l.b : l.a) !== item.from);

      if (allLinks.length === 0) {
        // Delay-Tolerant Networking: no neighbour in range → keep the packet, retry next tick.
        const key = `${node.id}:${item.frame.packet.packetId}`;
        if (!this.holdLogged.has(key)) {
          this.holdLogged.add(key);
          this.cb.stat('storeAndForwardHolds');
          this.cb.log('warn', `${node.label} nie ma nikogo w zasięgu — przechowuje wiadomość i wyśle ją, gdy ktoś się pojawi`);
        }
        continue;
      }
      if (targets.length === 0) {
        q[prio].shift(); // only the node we got it from is in range — nothing new to reach
        continue;
      }

      // Protokół wysyłania: węzeł NIE ma limitu nadawania (brak blokady duty-cycle).
      // Czas radiowy jest tylko zliczany informacyjnie; kolejność nadal wg priorytetów QoS.
      const usesLora = targets.some((l) => l.type === 'LORA_868MHZ');
      if (usesLora) {
        const toa = loraTimeOnAirMs(item.frame.bytes.length, { sf: this.sf });
        this.airUsed(node.id, now); // przycina okno 1 h i inicjalizuje licznik węzła
        this.air.get(node.id)!.push({ t: now, ms: toa });
        airChanged = true;
      }

      q[prio].shift();
      const ttlRemaining = item.ttl - 1;
      for (const l of targets) {
        const to = l.a === node.id ? l.b : l.a;
        this.cb.hop(
          {
            packetId: item.frame.packet.packetId,
            fromNodeId: node.id,
            toNodeId: to,
            ttlRemaining,
            priority: item.frame.packet.priority,
            linkType: l.type,
            timestamp: Date.now(),
          },
          item.frame.packet.type,
        );
        this.inFlight.push({ arriveAt: now + this.hopMs - 20, to, item: { frame: item.frame, ttl: ttlRemaining, from: node.id } });
      }
      this.cb.stat('hops', targets.length);
      this.cb.stat('bytesOnAir', item.frame.bytes.length);
    }

    if (airChanged) {
      for (const n of this.nodes) n.airtimeUsedMs = Math.round(this.airUsed(n.id, now));
      this.cb.topology(this.nodes.map((n) => ({ ...n })));
    }
    const depth: Record<string, number[]> = {};
    for (const [id, q] of this.queues) depth[id] = q.map((l) => l.length);
    this.cb.queues(depth);
  }

  setNodeOnline(id: string, online: boolean) {
    const n = this.node(id);
    if (!n || n.type === 'COMMAND_CENTER') return;
    n.online = online;
    this.relink();
    this.cb.log(online ? 'ok' : 'crit', online ? `${n.label} znów działa` : `Awaria: ${n.label} przestała działać (brak zasilania)`);
  }

  moveNode(id: string, lat: number, lon: number) {
    const n = this.node(id);
    if (!n) return;
    n.lat = lat;
    n.lon = lon;
    this.relink();
  }

  setSf(sf: SpreadingFactor) {
    this.sf = sf;
  }

  resetAirtime() {
    this.air.clear();
    this.holdLogged.clear();
    for (const n of this.nodes) n.airtimeUsedMs = 0;
    this.cb.topology(this.nodes.map((n) => ({ ...n })));
  }
}

/* eslint-disable @typescript-eslint/no-explicit-any */
class RemoteWsBackend implements MeshBackend {
  kind = 'REMOTE_WS' as const;
  private ws: WebSocket | null = null;
  private cb!: BackendCallbacks;
  private pending: Array<{ frame: MeshFrame; origin: string }> = [];
  private stopped = false;
  private retry = 0;
  private retryTimer: number | undefined;
  private sentTtl = new Map<string, number>();
  private countedTx = new Set<string>();
  private users = new Map<string, UserEntry>();
  private lastMessageAt = 0;
  private watchdog: number | undefined;
  private onVisible = () => {
    if (document.visibilityState === 'visible') this.checkAlive(true);
  };

  constructor(public url: string) {}

  start(cb: BackendCallbacks) {
    this.cb = cb;
    this.connect();
    // Telefon wraca z uśpienia (ekran, inna aplikacja): połączenie mogło umrzeć po cichu —
    // sprawdzamy od razu i łączymy się ponownie bez czekania.
    document.addEventListener('visibilitychange', this.onVisible);
    window.addEventListener('online', this.onVisible);
    this.watchdog = window.setInterval(() => this.checkAlive(false), 4000);
  }

  /** Router nadaje stan sieci co 2 s; dłuższa cisza = martwe połączenie. */
  private checkAlive(force: boolean) {
    if (this.stopped || document.visibilityState !== 'visible') return;
    const ws = this.ws;
    const silent = Date.now() - this.lastMessageAt > 7000;
    if (ws && ws.readyState === WebSocket.OPEN && !silent) return;
    if (ws && ws.readyState === WebSocket.CONNECTING && !force) return;
    if (ws && ws.readyState === WebSocket.OPEN && silent) this.cb.log('warn', 'Połączenie z siecią zamarło — łączę ponownie');
    this.reconnectNow();
  }

  private reconnectNow() {
    window.clearTimeout(this.retryTimer);
    const old = this.ws;
    if (old) {
      old.onopen = old.onmessage = old.onclose = old.onerror = null;
      try {
        old.close();
      } catch {
        /* ignore */
      }
    }
    this.ws = null;
    this.retry = 0;
    this.connect();
  }

  private connect() {
    if (this.stopped) return;
    this.cb.status('CONNECTING');
    const ws = new WebSocket(this.url);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      this.lastMessageAt = Date.now();
      this.cb.status('ONLINE');
      this.cb.log('ok', `Połączono z routerem mesh ${this.url}`);
      this.bindDevice();
      this.sendJson({ type: 'TOPOLOGY_SNAPSHOT' });
      for (const [userId, u] of this.users) this.sendJson({ type: 'REGISTER_USER', userId, nodeId: u.nodeId, places: u.places });
      // Store-and-forward flush in strict priority order (CRITICAL → LOW), each from its origin node.
      this.pending
        .sort((a, b) => a.frame.packet.priority - b.frame.packet.priority)
        .forEach((p) => {
          this.sendJson({ type: 'INJECT_FROM', nodeId: p.origin });
          ws.send(p.frame.bytes as Uint8Array<ArrayBuffer>);
        });
      this.pending = [];
    };
    ws.onmessage = (ev) => {
      this.lastMessageAt = Date.now();
      this.onMessage(ev.data);
    };
    ws.onclose = () => {
      this.cb.status('OFFLINE');
      if (this.stopped) return;
      const delay = Math.min(10_000, 500 * 2 ** this.retry++);
      this.cb.log('warn', `Utracono połączenie z routerem — ponowna próba za ${(delay / 1000).toFixed(1)} s`);
      this.retryTimer = window.setTimeout(() => this.connect(), delay);
    };
  }

  private sendJson(o: unknown) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(o));
  }

  /**
   * Telefon obywatela = własny węzeł w sieci (ID = jego identyfikator), więc wiadomości między
   * dwoma telefonami mają skąd i dokąd iść. Karta Sztabu przypina się do węzła Sztabu.
   */
  bindDevice() {
    const dev = this.cb.device();
    if (dev) {
      this.sendJson({ type: 'REGISTER_NODE', role: 'CITIZEN_PHONE', nodeId: dev.id, label: dev.label, lat: dev.lat, lon: dev.lon });
    } else {
      const cc = DEMO_NODES.find((n) => n.id === COMMAND_CENTER_ID)!;
      this.sendJson({ type: 'REGISTER_NODE', nodeId: cc.id, role: 'COMMAND_CENTER', label: cc.label });
    }
  }

  /**
   * Agent 2 router protocol (src/network/meshProtocol.ts). Deliveries are taken from
   * PACKET_DELIVERED events (they carry `frameHex` for every node), so the citizen's phone, the
   * demo peers and the Command Center all get their inboxes in remote mode too. Binary frames
   * (sent only to the node this socket is bound to = CC) would duplicate them and are ignored.
   */
  private onMessage(data: unknown) {
    if (data instanceof ArrayBuffer) return;
    let msg: any;
    try {
      msg = JSON.parse(String(data));
    } catch {
      return;
    }
    const type = String(msg.type ?? '').toUpperCase();
    const body = msg.payload ?? msg.data ?? msg;
    switch (type) {
      case 'TOPOLOGY_SNAPSHOT': {
        const nodes = body.topology?.nodes ?? body.nodes;
        if (Array.isArray(nodes)) this.cb.topology(nodes as MeshNode[]);
        const sf = body.topology?.radio?.spreadingFactor;
        if (typeof sf === 'number') this.cb.sf?.(sf as SpreadingFactor);
        return;
      }
      case 'PACKET_HOP': {
        const e = (body.event ?? body) as PacketHopEvent;
        this.cb.stat('hops');
        // one radio transmission reaches all neighbours: count its bytes once per (packet, sender)
        const tx = `${e.packetId}:${e.fromNodeId}`;
        if (typeof body.frameBytes === 'number' && !this.countedTx.has(tx)) {
          this.countedTx.add(tx);
          if (this.countedTx.size > 5000) this.countedTx.delete(this.countedTx.values().next().value as string);
          this.cb.stat('bytesOnAir', body.frameBytes);
        }
        this.cb.hop(e, body.msgType);
        return;
      }
      case 'PACKET_DELIVERED': {
        const e = body.event ?? body;
        if (typeof e.frameHex !== 'string') return;
        try {
          const bytes = Uint8Array.from(e.frameHex.match(/../g) ?? [], (h: string) => parseInt(h, 16));
          const decoded = codec.decode(bytes);
          const auth = isSignedType(decoded.type) && bytes.length >= 64 ? bytes.slice(bytes.length - 64) : undefined;
          // The router delivers the frame with the TTL left at that node; the bus keeps the
          // ORIGINAL TTL in `packet.ttl` (as the local simulator does) to compute hop counts.
          const original = this.sentTtl.get(decoded.packetId) ?? DEFAULT_TTL;
          this.cb.deliver(e.nodeId, { packet: { ...decoded, ttl: original }, bytes, auth }, e.ttlRemaining ?? decoded.ttl);
        } catch (err) {
          this.cb.log('warn', `Nie udało się zdekodować ramki z routera (${String(err)})`);
        }
        return;
      }
      case 'PACKET_DROPPED': {
        const reason = body.event?.reason;
        if (reason === 'DUPLICATE') this.cb.stat('duplicatesDropped');
        else if (reason === 'TTL_EXHAUSTED') this.cb.stat('ttlExpired');
        else if (reason === 'NODE_OFFLINE') this.cb.stat('lostToDeadNodes');
        else if (reason === 'DUTY_CYCLE_EXCEEDED') {
          this.cb.stat('dutyHolds');
        } else if (reason === 'MALFORMED') this.cb.log('warn', 'Router odrzucił uszkodzoną wiadomość');
        return;
      }
      case 'PACKET_STORED':
        this.cb.stat('storeAndForwardHolds');
        this.cb.log('warn', `${labelOf(String(body.event?.nodeId))} przechowuje wiadomość — wyśle ją, gdy pojawi się droga lub adresat`);
        return;
      case 'ROUTE_INFO':
        if (typeof body.packetId === 'string') this.cb.routeInfo(body.packetId, { place: body.place, waitingAt: body.waitingAt, via: body.via });
        return;
      case 'REGISTERED':
        this.cb.registered?.(typeof body.nodeId === 'string' ? body.nodeId : null, String(body.role ?? ''));
        return;
      case 'ERROR':
        this.cb.log('warn', `Router: ${String(body.message ?? '')}`);
        return;
      case 'LOG':
        this.cb.log(body.level ?? 'info', String(body.text ?? body.message ?? ''));
        return;
      default:
        return;
    }
  }

  stop() {
    this.stopped = true;
    window.clearTimeout(this.retryTimer);
    window.clearInterval(this.watchdog);
    document.removeEventListener('visibilitychange', this.onVisible);
    window.removeEventListener('online', this.onVisible);
    this.ws?.close();
  }

  inject(frame: MeshFrame, originNodeId: string) {
    this.cb.stat('originated');
    this.sentTtl.set(frame.packet.packetId, frame.packet.ttl);
    if (this.sentTtl.size > 2000) this.sentTtl.delete(this.sentTtl.keys().next().value as string);
    // The origin itself "has" its own packet immediately (same as the local simulator).
    this.cb.deliver(originNodeId, frame, frame.packet.ttl);
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.sendJson({ type: 'INJECT_FROM', nodeId: originNodeId });
      this.ws.send(frame.bytes as Uint8Array<ArrayBuffer>);
    } else {
      this.pending.push({ frame, origin: originNodeId });
      this.cb.log('warn', 'Router niedostępny — wiadomość czeka w kolejce i wyjdzie po połączeniu');
    }
  }

  setNodeOnline(id: string, online: boolean) {
    this.sendJson({ type: 'TOGGLE_NODE_STATUS', nodeId: id, online });
  }

  registerUser(userId: string, entry: UserEntry) {
    this.users.set(userId, entry);
    this.sendJson({ type: 'REGISTER_USER', userId, nodeId: entry.nodeId, places: entry.places });
  }

  moveNode(id: string, lat: number, lon: number) {
    this.sendJson({ type: 'MOVE_NODE', nodeId: id, lat, lon });
  }

  setSf(sf: SpreadingFactor) {
    this.sendJson({ type: 'SET_SPREADING_FACTOR', sf });
  }

  resetAirtime() {
    this.sendJson({ type: 'RESET_AIRTIME' });
  }
}

/* --------------------------------------------------------------------- bus */

/** Nazwa węzła do komunikatów (bez kodów). */
export function labelOf(id: string): string {
  if (id === COMMAND_CENTER_ID) return 'Sztab';
  const label = meshBus.nodeById(id)?.label;
  return label ? label.replace(/^LoRa /, 'Brama ') : 'telefon obywatela';
}

/** Rodzaj wiadomości w zwykłym języku (dopełniacz/biernik do zdań typu „Sztab otrzymał …”). */
export const MSG_HUMAN: Record<MsgType, string> = {
  [MsgType.GLOBAL_ALERT]: 'alert',
  [MsgType.HAZARD_REPORT]: 'zgłoszenie zagrożenia',
  [MsgType.RESOURCE_UPDATE]: 'aktualizację zasobów',
  [MsgType.P2P_DM]: 'prywatną wiadomość',
  [MsgType.ACK]: 'potwierdzenie odbioru',
};

export interface PacketInit {
  type: MsgType;
  senderId: string;
  lat: number;
  lon: number;
  subtype: number;
  payloadText: string;
  priority?: Priority;
  ttl?: number;
  targetId?: string;
  timestamp?: number;
  /** Optional fixed Packet_ID (e.g. to resend the same packet); random by default. */
  packetId?: string;
}

export function defaultPriority(type: MsgType): Priority {
  switch (type) {
    case MsgType.GLOBAL_ALERT:
      return Priority.CRITICAL;
    case MsgType.HAZARD_REPORT:
      return Priority.HIGH;
    case MsgType.RESOURCE_UPDATE:
      return Priority.MEDIUM;
    default:
      return Priority.LOW;
  }
}

/**
 * Build + binary-encode a packet with Agent 1's codec. Command Center packets (GLOBAL_ALERT,
 * RESOURCE_UPDATE) get a 64 B Ed25519 signature over the frame with byte 1 (Prio/TTL) masked,
 * so relays can decrement TTL without breaking it. P2P_DM payloads must already be the Base64
 * ciphertext from `encryptP2PMessage` (the codec sends them as raw bytes).
 */
export function buildFrame(init: PacketInit): MeshFrame {
  const timestamp = init.timestamp ?? Math.floor(Date.now() / 1000);
  const payloadText =
    init.type === MsgType.P2P_DM || init.type === MsgType.ACK
      ? init.payloadText
      : truncateUtf8(init.payloadText, MAX_PAYLOAD_LEN[init.type]);
  const base: Omit<DecodedPacket, 'rawByteLength'> = {
    version: 1,
    type: init.type,
    priority: init.priority ?? defaultPriority(init.type),
    ttl: init.ttl ?? (isBroadcastType(init.type) ? DEFAULT_TTL : ROUTED_TTL),
    packetId: init.packetId ?? makePacketId(init.senderId, timestamp, payloadText),
    senderId: init.senderId,
    targetId: init.targetId ?? BROADCAST_ID,
    timestamp,
    lat: init.lat,
    lon: init.lon,
    subtype: init.subtype,
    payloadText,
  };
  const bytes = codec.encode(base);
  const signed = isSignedType(init.type);
  const auth = signed ? bytes.slice(bytes.length - 64) : undefined;
  return { packet: { ...base, rawByteLength: bytes.length, isVerifiedSignature: signed || undefined }, auth, bytes };
}

type Listener = () => void;

class MeshBus {
  private backend: MeshBackend | null = null;
  private listeners = new Set<Listener>();
  private hopKey = 0;
  private logId = 0;
  private visSeen = new Map<string, Set<string>>();
  private notifyScheduled = false;
  private pruneTimer: number | undefined;

  state: MeshState = {
    backend: 'LOCAL_SIM',
    backendStatus: 'CONNECTING',
    nodes: [],
    links: [],
    hops: [],
    log: [],
    stats: emptyStats(),
    ccInbox: [],
    deliveries: {},
    recentFrames: [],
    queueDepth: {},
    routeTree: {},
    sf: 9,
    myNodeId: DEFAULT_MY_NODE,
    trace: null,
    slowMotion: false,
  };

  subscribe = (l: Listener) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };

  getSnapshot = () => this.state;

  private set(patch: Partial<MeshState>) {
    this.state = { ...this.state, ...patch };
    if (!this.notifyScheduled) {
      this.notifyScheduled = true;
      queueMicrotask(() => {
        this.notifyScheduled = false;
        this.listeners.forEach((l) => l());
      });
    }
  }

  log(level: LogEntry['level'], text: string) {
    const entry: LogEntry = { id: ++this.logId, t: Date.now(), level, text };
    this.set({ log: [entry, ...this.state.log].slice(0, 250) });
  }

  private callbacks(): BackendCallbacks {
    return {
      status: (s) => this.set({ backendStatus: s }),
      topology: (nodes) => this.set({ nodes, links: computeLinks(nodes) }),
      hop: (e, msgType) => {
        let seenAtTo = this.visSeen.get(e.toNodeId);
        if (!seenAtTo) this.visSeen.set(e.toNodeId, (seenAtTo = new Set()));
        const duplicate = seenAtTo.has(e.packetId);
        seenAtTo.add(e.packetId);
        if (seenAtTo.size > SEEN_CAP) seenAtTo.delete(seenAtTo.values().next().value as string);
        const patch: Partial<MeshState> = {};
        const tr = this.state.trace;
        if (tr && tr.packetId === e.packetId) {
          patch.trace = duplicate ? { ...tr, duplicates: tr.duplicates + 1 } : { ...tr, reached: tr.reached + 1, lastArrivalAt: Date.now() };
        }
        // Kopie, które węzeł już ma, nie są rysowane (w gęstej siatce byłoby ich setki) — tylko liczone.
        if (!duplicate) {
          const hop: VisualHop = { ...e, key: ++this.hopKey, startedAt: performance.now(), durationMs: this.hopMs(), msgType, duplicate };
          patch.hops = [...this.state.hops, hop];
          const tree = { ...(this.state.routeTree[e.packetId] ?? {}), [e.toNodeId]: e.fromNodeId };
          const keys = Object.keys(this.state.routeTree);
          const routeTree = { ...this.state.routeTree, [e.packetId]: tree };
          if (keys.length > 120) delete routeTree[keys[0]];
          patch.routeTree = routeTree;
        }
        this.set(patch);
      },
      deliver: (nodeId, frame, ttl) => {
        const { packet } = frame;
        const d: Delivery = {
          frame,
          nodeId,
          receivedAt: Date.now(),
          hopCount: Math.max(0, packet.ttl - ttl),
          // Every receiver checks the Command Center signature on the bytes it got (fail-closed).
          verified: isSignedType(packet.type) ? signer.verifyFrame(frame.bytes) : undefined,
        };
        const list = [d, ...(this.state.deliveries[nodeId] ?? [])].slice(0, 80);
        const patch: Partial<MeshState> = { deliveries: { ...this.state.deliveries, [nodeId]: list } };
        const tr = this.state.trace;
        if (tr && tr.packetId === packet.packetId && tr.targetNodeId === nodeId && tr.targetReachedAt === null && nodeId !== tr.originNodeId) {
          patch.trace = { ...tr, targetReachedAt: Date.now(), targetHops: d.hopCount };
        }
        if (nodeId === COMMAND_CENTER_ID) {
          patch.ccInbox = [d, ...this.state.ccInbox].slice(0, 500);
          if (packet.senderId !== COMMAND_CENTER_ID && packet.type !== MsgType.ACK) {
            const from = this.traceOrigin.get(packet.packetId);
            this.log('info', `Sztab otrzymał ${MSG_HUMAN[packet.type]}${from ? ` od: ${labelOf(from)}` : ''} (${d.hopCount} ${hopsWord(d.hopCount)})`);
          }
        }
        this.state = { ...this.state, ...patch };
        this.bump('delivered');
      },
      log: (level, text) => this.log(level, text),
      stat: (k, n = 1) => this.bump(k, n),
      queues: (queueDepth) => this.set({ queueDepth }),
      sf: (sf) => {
        if (sf !== this.state.sf) this.set({ sf });
      },
      lookupUser: (id) => this.directory.get(id),
      device: () => this.device,
      registered: (nodeId, role) => {
        if (role === 'CITIZEN_PHONE' && nodeId && this.device) this.set({ myNodeId: nodeId });
      },
      routeInfo: (packetId, info) => {
        const tr = this.state.trace;
        if (!tr || tr.packetId !== packetId) return;
        this.set({
          trace: {
            ...tr,
            ...(info.place ? { place: info.place } : {}),
            ...(info.via ? { via: info.via } : {}),
            waitingAt: info.delivered ? undefined : (info.waitingAt ?? tr.waitingAt),
          },
        });
      },
    };
  }

  private bump(k: keyof MeshStats, n = 1) {
    this.set({ stats: { ...this.state.stats, [k]: this.state.stats[k] + n } });
  }

  private use(backend: MeshBackend) {
    this.backend?.stop();
    if (backend.kind === 'LOCAL_SIM' && this.state.myNodeId !== DEFAULT_MY_NODE) this.set({ myNodeId: DEFAULT_MY_NODE });
    this.visSeen.clear();
    this.backend = backend;
    this.set({ backend: backend.kind, backendUrl: backend.url, hops: [], queueDepth: {} });
    backend.start(this.callbacks());
    backend.setSf(this.state.sf);
    if (this.state.slowMotion) backend.setHopMs?.(SLOW_HOP_MS);
    for (const [userId, u] of this.directory) backend.registerUser?.(userId, u);
    window.clearInterval(this.pruneTimer);
    this.pruneTimer = window.setInterval(() => {
      const now = performance.now();
      const hops = this.state.hops.filter((h) => now - h.startedAt < h.durationMs + 250);
      if (hops.length !== this.state.hops.length) this.set({ hops });
    }, 200);
  }

  useLocal() {
    this.use(new LocalSimBackend());
  }

  useRemote(url: string) {
    this.use(new RemoteWsBackend(url));
  }

  /**
   * `?mesh=local` | `?mesh=ws://host:8080` | default: probe the router, else local sim.
   * Default router URL: same-origin `/mesh`, proxied by Vite (dev and preview) to the router on
   * :8080 — works over HTTPS as `wss://` on phones. No router → local in-browser simulator.
   */
  autoConnect() {
    const param = new URLSearchParams(location.search).get('mesh');
    if (param === 'local') return this.useLocal();
    if (param?.startsWith('ws')) return this.useRemote(param);
    const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host || 'localhost:5173'}/mesh`;
    let settled = false;
    const probe = new WebSocket(url);
    const fallback = () => {
      if (settled) return;
      settled = true;
      probe.onopen = probe.onerror = null;
      try {
        probe.close();
      } catch {
        /* ignore */
      }
      this.useLocal();
      this.log('info', 'Brak routera sieci — działa symulator w przeglądarce');
    };
    const t = window.setTimeout(fallback, 1500);
    probe.onerror = () => {
      window.clearTimeout(t);
      fallback();
    };
    probe.onopen = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(t);
      probe.close();
      this.useRemote(url);
    };
  }

  /** The origin already has its own packet: a hop back to it is drawn as a duplicate. */
  private markOrigin(originNodeId: string, packetId: string) {
    let seen = this.visSeen.get(originNodeId);
    if (!seen) this.visSeen.set(originNodeId, (seen = new Set()));
    seen.add(packetId);
  }

  private traceOrigin = new Map<string, string>();
  private directory = new Map<string, UserEntry>();
  private device: DeviceInfo | null = null;

  /**
   * Telefon obywatela: przy routerze serwerowym dostaje własny węzeł (ID = identyfikator
   * użytkownika). W symulatorze w przeglądarce zostaje „mój telefon” z topologii demo.
   */
  attachDevice(d: DeviceInfo) {
    const same = this.device?.id === d.id;
    this.device = d;
    if (!same) this.backend?.bindDevice?.();
  }

  detachDevice() {
    if (!this.device) return;
    this.device = null;
    this.backend?.bindDevice?.();
    this.set({ myNodeId: DEFAULT_MY_NODE });
  }

  /** Rejestracja miejsc użytkownika (dom/szkoła/praca) — wg nich bramy LoRa szukają adresata. */
  registerUser(userId: string, nodeId: string, places: Place[]) {
    this.directory.set(userId, { nodeId, places });
    this.backend?.registerUser?.(userId, { nodeId, places });
  }

  lookupUser(userId: string) {
    return this.directory.get(userId);
  }

  private hopMs() {
    return this.state.slowMotion && this.backend?.kind === 'LOCAL_SIM' ? SLOW_HOP_MS : HOP_MS;
  }

  /** Każda nowa wiadomość (poza ACK) staje się „ostatnim zdarzeniem” w panelu symulatora. */
  private startTrace(frame: MeshFrame, originNodeId: string) {
    const p = frame.packet;
    this.traceOrigin.set(p.packetId, originNodeId);
    if (this.traceOrigin.size > 300) this.traceOrigin.delete(this.traceOrigin.keys().next().value as string);
    if (p.type === MsgType.ACK) return;
    const targetNodeId =
      p.type === MsgType.GLOBAL_ALERT
        ? this.state.myNodeId
        : p.type === MsgType.P2P_DM
          ? (this.directory.get(p.targetId)?.nodeId ?? this.state.nodes.find((n) => n.id === p.targetId)?.id ?? null)
          : COMMAND_CENTER_ID;
    this.set({
      trace: {
        packetId: p.packetId,
        type: p.type,
        originNodeId,
        targetNodeId: targetNodeId === originNodeId ? null : targetNodeId,
        attack: p.type === MsgType.GLOBAL_ALERT && originNodeId !== COMMAND_CENTER_ID,
        startedAt: Date.now(),
        frameBytes: frame.bytes.length,
        reached: 0,
        duplicates: 0,
        lastArrivalAt: null,
        targetReachedAt: null,
        targetHops: null,
        broadcast: isBroadcastType(p.type),
      },
    });
  }

  setSlowMotion(on: boolean) {
    this.set({ slowMotion: on });
    this.backend?.setHopMs?.(on ? SLOW_HOP_MS : HOP_MS);
  }

  send(init: PacketInit, originNodeId: string): MeshFrame {
    const frame = buildFrame(init);
    this.markOrigin(originNodeId, frame.packet.packetId);
    this.startTrace(frame, originNodeId);
    this.set({ recentFrames: [frame, ...this.state.recentFrames].slice(0, 30) });
    this.backend?.inject(frame, originNodeId);
    return frame;
  }

  /** Injects an already-encoded frame (e.g. a forged alert in the attack demo). */
  injectFrame(bytes: Uint8Array, originNodeId: string): MeshFrame {
    const packet = codec.decode(bytes);
    const frame: MeshFrame = { packet, bytes, auth: isSignedType(packet.type) ? bytes.slice(bytes.length - 64) : undefined };
    this.markOrigin(originNodeId, packet.packetId);
    this.startTrace(frame, originNodeId);
    this.set({ recentFrames: [frame, ...this.state.recentFrames].slice(0, 30) });
    this.backend?.inject(frame, originNodeId);
    return frame;
  }

  setNodeOnline(id: string, online: boolean) {
    this.backend?.setNodeOnline(id, online);
  }

  toggleNode(id: string) {
    const n = this.state.nodes.find((x) => x.id === id);
    if (n && n.type !== 'COMMAND_CENTER') this.setNodeOnline(id, !n.online);
  }

  moveNode(id: string, lat: number, lon: number) {
    this.backend?.moveNode(id, lat, lon);
  }

  setSf(sf: SpreadingFactor) {
    this.set({ sf });
    this.backend?.setSf(sf);
    this.log('info', `Zmieniono zasięg/prędkość LoRa (SF${sf})`);
  }

  resetAirtime() {
    this.backend?.resetAirtime();
    this.log('info', 'Wyzerowano liczniki czasu nadawania');
  }

  resetStats() {
    this.set({ stats: emptyStats() });
  }

  setMyNode(id: string) {
    this.set({ myNodeId: id });
  }

  nodeById(id: string) {
    return this.state.nodes.find((n) => n.id === id);
  }
}

export const meshBus = new MeshBus();

function hopsWord(n: number) {
  return n === 1 ? 'przeskok' : n >= 2 && n <= 4 ? 'przeskoki' : 'przeskoków';
}

export function useMesh<T>(select: (s: MeshState) => T): T {
  const state = useSyncExternalStore(meshBus.subscribe, meshBus.getSnapshot);
  return select(state);
}
