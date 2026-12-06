/**
 * WebSocket control protocol between the Mesh Router (`server/`) and clients (`meshClient.ts`).
 *
 * Transport rules:
 *  - Binary WebSocket messages carry raw OMNI-BIN-v1 frames (client → server: inject at my node;
 *    server → client: frame received by my node).
 *  - Text WebSocket messages carry the JSON control messages defined below.
 */
import type { MeshNode, PacketHopEvent, Priority } from '../shared/contracts';
import type { Place, RouteVia } from './routing';

export const MESH_DEFAULT_PORT = 8080;
export const MESH_WS_PATH = '/mesh';

export type NodeType = MeshNode['type'];
/** OBSERVER = a client that only watches the network (Mesh Visualizer), without its own node. */
export type NodeRole = NodeType | 'OBSERVER';
export type LinkType = PacketHopEvent['linkType'];

export interface MeshNodeState extends MeshNode {
  /** 1% sub-band (868.0–868.6 MHz) budget, ms per sliding hour. `airtimeUsedMs` refers to this band. */
  airtimeBudgetMs: number;
  /** 10% sub-band (869.4–869.65 MHz) reserved for PRIO_0 alerts. */
  airtimeCriticalUsedMs: number;
  airtimeCriticalBudgetMs: number;
  /** Frames waiting in the node's 4 QoS priority queues. */
  queueDepth: number;
  /** Frames held for Store-and-Forward. */
  heldPackets: number;
  /** True for nodes seeded by the simulator (gateways, CC, virtual phones). */
  virtual: boolean;
  /** Number of WebSocket clients bound to this node. */
  connectedClients: number;
}

export interface MeshLink {
  source: string;
  target: string;
  linkType: LinkType;
  distanceKm: number;
}

export interface TopologySnapshot {
  nodes: MeshNodeState[];
  links: MeshLink[];
  generatedAt: number;
  radio: { spreadingFactor: number; bandwidthHz: number; hopDelayMs: number };
}

export type DropReason =
  | 'DUPLICATE'            // packet_id already in seenPackets
  | 'TTL_EXHAUSTED'        // received with TTL 0 — delivered locally but not forwarded
  | 'NODE_OFFLINE'         // receiving node is dead (kill switch)
  | 'DUTY_CYCLE_EXCEEDED'  // LoRa airtime budget exhausted, LoRa part of the transmission skipped
  | 'MALFORMED';

// ---------- client → server ----------

export type ClientControlMessage =
  | { type: 'REGISTER_NODE'; role: NodeRole; nodeId?: string; label?: string; lat?: number; lon?: number }
  | { type: 'TOGGLE_NODE_STATUS'; nodeId: string; online: boolean }
  | { type: 'MOVE_NODE'; nodeId: string; lat: number; lon: number }
  | { type: 'TOPOLOGY_SNAPSHOT' }
  | { type: 'RESET_SIMULATION' }
  /**
   * Single-laptop demo (Agent 4 shell): the NEXT binary frame from this socket is injected at
   * `nodeId` instead of the node the socket is bound to (e.g. the citizen's virtual phone).
   */
  | { type: 'INJECT_FROM'; nodeId: string }
  | { type: 'SET_SPREADING_FACTOR'; sf: number }
  | { type: 'RESET_AIRTIME' }
  /**
   * Miejsca użytkownika (dom / szkoła / praca) i węzeł, z którego teraz nadaje — wg nich bramy
   * LoRa szukają adresata wiadomości prywatnych (src/network/routing.ts).
   */
  | { type: 'REGISTER_USER'; userId: string; nodeId: string; places: Place[] };

// ---------- server → client ----------

export interface PacketDroppedEvent { packetId: string; nodeId: string; reason: DropReason; timestamp: number }
export interface PacketStoredEvent { packetId: string; nodeId: string; timestamp: number }
export interface PacketDeliveredEvent {
  packetId: string;
  nodeId: string;
  ttlRemaining: number;
  priority: Priority;
  timestamp: number;
  /** MsgType of the frame (lets observers colour/label without decoding). */
  msgType?: number;
  /** Full frame as hex — lets an omniscient observer (the visualizer / single-laptop demo) show what each node received. */
  frameHex?: string;
}

export type ServerControlMessage =
  | { type: 'REGISTERED'; nodeId: string | null; role: NodeRole }
  | { type: 'TOPOLOGY_SNAPSHOT'; topology: TopologySnapshot }
  | { type: 'PACKET_HOP'; event: PacketHopEvent; msgType?: number; frameBytes?: number }
  | { type: 'PACKET_DROPPED'; event: PacketDroppedEvent }
  | { type: 'PACKET_STORED'; event: PacketStoredEvent }
  | { type: 'PACKET_DELIVERED'; event: PacketDeliveredEvent }
  /** Trasowana paczka: do którego miejsca adresata zmierza / w której bramie czeka. */
  | { type: 'ROUTE_INFO'; packetId: string; place?: Place; waitingAt?: string; via?: RouteVia }
  | { type: 'ERROR'; message: string };

const PLACE_KINDS: readonly Place['kind'][] = ['home', 'school', 'work'];
const ROLES: readonly NodeRole[] = ['CITIZEN_PHONE', 'LORA_GATEWAY', 'COMMAND_CENTER', 'OBSERVER'];

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function isLatLon(lat: unknown, lon: unknown): boolean {
  return isFiniteNumber(lat) && isFiniteNumber(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
}

/** Validates an untrusted JSON control message from a client. Returns null if invalid. */
export function parseClientMessage(raw: string): ClientControlMessage | null {
  let msg: any;
  try {
    msg = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!msg || typeof msg !== 'object') return null;
  switch (msg.type) {
    case 'REGISTER_NODE': {
      if (!ROLES.includes(msg.role)) return null;
      if (msg.nodeId !== undefined && typeof msg.nodeId !== 'string') return null;
      if (msg.label !== undefined && typeof msg.label !== 'string') return null;
      const hasPos = msg.lat !== undefined || msg.lon !== undefined;
      if (hasPos && !isLatLon(msg.lat, msg.lon)) return null;
      return {
        type: 'REGISTER_NODE',
        role: msg.role,
        nodeId: msg.nodeId?.slice(0, 64),
        label: msg.label?.slice(0, 64),
        lat: hasPos ? msg.lat : undefined,
        lon: hasPos ? msg.lon : undefined,
      };
    }
    case 'TOGGLE_NODE_STATUS':
      if (typeof msg.nodeId !== 'string' || typeof msg.online !== 'boolean') return null;
      return { type: 'TOGGLE_NODE_STATUS', nodeId: msg.nodeId, online: msg.online };
    case 'MOVE_NODE':
      if (typeof msg.nodeId !== 'string' || !isLatLon(msg.lat, msg.lon)) return null;
      return { type: 'MOVE_NODE', nodeId: msg.nodeId, lat: msg.lat, lon: msg.lon };
    case 'TOPOLOGY_SNAPSHOT':
      return { type: 'TOPOLOGY_SNAPSHOT' };
    case 'RESET_SIMULATION':
      return { type: 'RESET_SIMULATION' };
    case 'INJECT_FROM':
      if (typeof msg.nodeId !== 'string' || msg.nodeId.length > 64) return null;
      return { type: 'INJECT_FROM', nodeId: msg.nodeId };
    case 'SET_SPREADING_FACTOR':
      if (!Number.isInteger(msg.sf) || msg.sf < 7 || msg.sf > 12) return null;
      return { type: 'SET_SPREADING_FACTOR', sf: msg.sf };
    case 'RESET_AIRTIME':
      return { type: 'RESET_AIRTIME' };
    case 'REGISTER_USER': {
      if (typeof msg.userId !== 'string' || msg.userId.length > 64) return null;
      if (typeof msg.nodeId !== 'string' || msg.nodeId.length > 64) return null;
      if (!Array.isArray(msg.places) || msg.places.length > 3) return null;
      const places: Place[] = [];
      for (const p of msg.places) {
        if (!p || !PLACE_KINDS.includes(p.kind) || !isLatLon(p.lat, p.lon)) return null;
        places.push({ kind: p.kind, label: typeof p.label === 'string' ? p.label.slice(0, 120) : '', lat: p.lat, lon: p.lon });
      }
      return { type: 'REGISTER_USER', userId: msg.userId, nodeId: msg.nodeId, places };
    }
    default:
      return null;
  }
}

/** Parses a server control message (trusted source, light validation). */
export function parseServerMessage(raw: string): ServerControlMessage | null {
  try {
    const msg = JSON.parse(raw);
    return msg && typeof msg.type === 'string' ? (msg as ServerControlMessage) : null;
  } catch {
    return null;
  }
}
