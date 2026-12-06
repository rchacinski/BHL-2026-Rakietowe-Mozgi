import {
  type DecodedPacket,
  HazardCode,
  type MsgType,
  type Priority,
  ResourceCode,
} from '../../shared/contracts';
import { createDemoIdentity } from '../../protocol/crypto';

export type CitizenTab = 'map' | 'chat' | 'status';

export type MeshLinkStatus = 'BLE_P2P' | 'LORA_BRIDGE' | 'OFFLINE_QUEUE';

export type MessageDeliveryStatus = 'queued' | 'sent_mesh' | 'acked';

export interface GeoPoint {
  lat: number;
  lon: number;
}

export interface CitizenIdentity {
  senderId: string; // e.g. "AEG-7F9A-3C12"
  displayName: string;
  boxPublicKey: string; // Base64 X25519 public key
  signPublicKey: string; // Base64 Ed25519 public key
}

export interface TrustedContact {
  id: string; // e.g. "AEG-4B12-9E01"
  name: string;
  boxPublicKey: string;
  addedAt: number;
  lastSeenAt?: number;
}

export interface P2PChatMessage {
  id: string;
  packetId: string;
  contactId: string;
  senderId: string;
  text: string;
  timestamp: number;
  isOutgoing: boolean;
  status: MessageDeliveryStatus;
  ttlRemaining?: number;
}

export interface ResourcePin {
  id: string;
  code: ResourceCode;
  name: string;
  description: string;
  lat: number;
  lon: number;
  status: 'AKTYWNY' | 'WYCZERPANY';
  updatedAt: number;
}

export interface HazardPin {
  id: string;
  packetId: string;
  code: HazardCode;
  note: string;
  lat: number;
  lon: number;
  senderId: string;
  timestamp: number;
  verified: boolean;
  radiusMeters: number;
}

export interface GlobalAlertItem {
  packetId: string;
  title: string;
  instructions: string;
  lat: number;
  lon: number;
  timestamp: number;
  isVerifiedSignature: boolean;
  subtype?: number;
}

export interface OutboundDispatchPayload {
  type: MsgType;
  priority: Priority;
  targetId: string;
  lat: number;
  lon: number;
  subtype: number;
  payloadText: string;
}

/**
 * Optional integration bridge passed from App.tsx (Agent 4) to connect
 * CitizenView with Agent 1's offlineStore/crypto and Agent 2's meshClient.
 * When omitted, CitizenView runs cleanly with local IndexedDB/state fallback.
 */
export interface CitizenBridge {
  identity?: CitizenIdentity;
  isOnline?: boolean;
  meshLinkStatus?: MeshLinkStatus;
  airtimeUsedMs?: number;
  queuedCount?: number;
  resources?: ResourcePin[];
  hazards?: HazardPin[];
  activeAlert?: GlobalAlertItem | null;
  contacts?: TrustedContact[];
  messages?: P2PChatMessage[];
  onSendHazardReport?: (report: {
    code: HazardCode;
    note: string;
    lat: number;
    lon: number;
  }) => Promise<DecodedPacket | void> | void;
  onSendP2PMessage?: (msg: {
    contact: TrustedContact;
    text: string;
    lat: number;
    lon: number;
  }) => Promise<P2PChatMessage | void> | void;
  onAddContact?: (contact: TrustedContact) => Promise<void> | void;
  /** Position of this phone (= its node on the mesh graph). */
  userLocation?: GeoPoint;
  /** Demo: move this phone — the node moves on the mesh graph too. */
  onChangeLocation?: (loc: GeoPoint) => void;
  /** Last GLOBAL_ALERT rejected because its Ed25519 signature did not match the Sztab key. */
  rejectedAlert?: { packetId: string; text: string; at: number } | null;
  /** Zaproszenia do znajomych (ktoś zeskanował mój kod QR) czekające na decyzję. */
  friendRequests?: PendingFriendRequest[];
  onAcceptFriend?: (senderId: string) => Promise<void> | void;
  onRejectFriend?: (senderId: string) => void;
}

export interface PendingFriendRequest {
  senderId: string;
  name: string;
  boxPublicKey: string;
  packetId: string;
  receivedAt: number;
}

export const HAZARD_META: Record<
  HazardCode,
  { label: string; shortLabel: string; color: string; bgClass: string; borderClass: string }
> = {
  [HazardCode.FLOOD]: {
    label: 'Zalanie / Podtopienie',
    shortLabel: 'Zalanie',
    color: '#38bdf8',
    bgClass: 'bg-sky-950/80 text-sky-200',
    borderClass: 'border-sky-500',
  },
  [HazardCode.FIRE]: {
    label: 'Pożar / Zadymienie',
    shortLabel: 'Pożar',
    color: '#ef4444',
    bgClass: 'bg-red-950/80 text-red-200',
    borderClass: 'border-red-500',
  },
  [HazardCode.POWER_OUTAGE]: {
    label: 'Brak prądu / Awaria sieci',
    shortLabel: 'Brak prądu',
    color: '#f59e0b',
    bgClass: 'bg-amber-950/80 text-amber-200',
    borderClass: 'border-amber-500',
  },
  [HazardCode.MEDICAL_EMERGENCY]: {
    label: 'Ranni / Pomoc medyczna',
    shortLabel: 'Ranni',
    color: '#f43f5e',
    bgClass: 'bg-rose-950/80 text-rose-200',
    borderClass: 'border-rose-500',
  },
  [HazardCode.ROAD_BLOCKED]: {
    label: 'Blokada drogi / Zawalisko',
    shortLabel: 'Blokada drogi',
    color: '#fb923c',
    bgClass: 'bg-orange-950/80 text-orange-200',
    borderClass: 'border-orange-500',
  },
};

export const RESOURCE_META: Record<
  ResourceCode,
  { label: string; color: string; badgeClass: string }
> = {
  [ResourceCode.WATER]: {
    label: 'Punkt wody pitnej',
    color: '#06b6d4',
    badgeClass: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/60',
  },
  [ResourceCode.GENERATOR]: {
    label: 'Agregat / Ładowanie',
    color: '#eab308',
    badgeClass: 'bg-yellow-500/20 text-yellow-300 border-yellow-500/60',
  },
  [ResourceCode.SHELTER]: {
    label: 'Schron / Punkt ewakuacji',
    color: '#10b981',
    badgeClass: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/60',
  },
  [ResourceCode.MEDICAL_POINT]: {
    label: 'Punkt medyczny',
    color: '#22d3ee',
    badgeClass: 'bg-teal-500/20 text-teal-300 border-teal-500/60',
  },
};

export const DEFAULT_WARSAW_COORDS: GeoPoint = {
  lat: 52.2297,
  lon: 21.0122,
};

export const INITIAL_WARSAW_RESOURCES: ResourcePin[] = [
  {
    id: 'res-pw-water',
    code: ResourceCode.WATER,
    name: 'Politechnika Warszawska — Beczkowóz',
    description: 'Zapas wody pitnej 10 000L, dystrybucja ciągła.',
    lat: 52.2206,
    lon: 21.0108,
    status: 'AKTYWNY',
    updatedAt: Math.floor(Date.now() / 1000) - 600,
  },
  {
    id: 'res-centrum-water',
    code: ResourceCode.WATER,
    name: 'Metro Centrum — Punkt Wody',
    description: 'Punkt czerpania wody awaryjnej przy wejściu głównym.',
    lat: 52.2302,
    lon: 21.0106,
    status: 'AKTYWNY',
    updatedAt: Math.floor(Date.now() / 1000) - 900,
  },
  {
    id: 'res-stadion-shelter',
    code: ResourceCode.SHELTER,
    name: 'PGE Narodowy — Punkt Ewakuacyjny',
    description: 'Schronienie dla 1500 osób, ogrzewanie i łóżka polowe.',
    lat: 52.2395,
    lon: 21.0458,
    status: 'AKTYWNY',
    updatedAt: Math.floor(Date.now() / 1000) - 1200,
  },
  {
    id: 'res-banacha-med',
    code: ResourceCode.MEDICAL_POINT,
    name: 'Szpital Banacha — Zasilanie Awaryjne',
    description: 'Punkt triażu medycznego i agregat wysokiej mocy.',
    lat: 52.2089,
    lon: 20.9852,
    status: 'AKTYWNY',
    updatedAt: Math.floor(Date.now() / 1000) - 1500,
  },
  {
    id: 'res-praski-gen',
    code: ResourceCode.GENERATOR,
    name: 'Szpital Praski — Stacja Ładowania',
    description: 'Ładowanie telefonów i krótkofalówek (24/7).',
    lat: 52.2561,
    lon: 21.0332,
    status: 'AKTYWNY',
    updatedAt: Math.floor(Date.now() / 1000) - 1800,
  },
  {
    id: 'res-mokotow-water',
    code: ResourceCode.WATER,
    name: 'Metro Racławicka — Zbiornik Wody',
    description: 'Chwilowy brak ciśnienia, oczekiwana dostawa cysterny.',
    lat: 52.1984,
    lon: 21.0124,
    status: 'WYCZERPANY',
    updatedAt: Math.floor(Date.now() / 1000) - 300,
  },
];

// Real (deterministic) demo key pair — the same "Anna" that Agent 1 seeds into the offline DB
// and that the demo peer phone (shell/demoPeers.ts) answers as. A fake key would make E2EE fail.
const DEMO_FRIEND_IDENTITY = createDemoIdentity(0x21);

export const DEMO_FRIEND_CONTACT: TrustedContact = {
  id: DEMO_FRIEND_IDENTITY.senderId,
  name: 'Anna Kowalska (Zespół Medyczny)',
  boxPublicKey: DEMO_FRIEND_IDENTITY.boxPublicKeyBase64,
  addedAt: Math.floor(Date.now() / 1000) - 3600,
};

/**
 * Calculates distance in meters between two WGS84 coordinates using Haversine formula.
 */
export function haversineDistanceMeters(a: GeoPoint, b: GeoPoint): number {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);

  const sinDLat = Math.sin(dLat / 2);
  const sinDLon = Math.sin(dLon / 2);
  const h = sinDLat * sinDLat + Math.cos(lat1) * Math.cos(lat2) * sinDLon * sinDLon;
  return 2 * R * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

export function formatDistance(meters: number): string {
  if (meters < 1000) {
    return `${Math.round(meters)} m`;
  }
  return `${(meters / 1000).toFixed(1)} km`;
}

export function formatTimeShort(unixSeconds: number): string {
  const date = new Date(unixSeconds * 1000);
  return date.toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' });
}
