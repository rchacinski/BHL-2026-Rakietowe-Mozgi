import Dexie, { type Table } from 'dexie';
import {
  type DecodedPacket,
  type HazardCode,
  MsgType,
  type Priority,
  ResourceCode,
} from '../shared/contracts';
import { createDemoIdentity } from '../protocol/crypto';
import { MAX_SEEN_PACKETS } from '../protocol/deduplicator';

export type DeliveryStatus = 'QUEUED' | 'SENT' | 'DELIVERED';
/** Same values as the Command Center (`command/resources.ts`) and RESOURCE_UPDATE payloads. */
export type ResourceStatus = 'ACTIVE' | 'LOW' | 'DEPLETED';
const RESOURCE_STATUSES: readonly ResourceStatus[] = ['ACTIVE', 'LOW', 'DEPLETED'];
export type ReportVerificationStatus =
  | 'UNVERIFIED'
  | 'CORROBORATED'
  | 'VERIFIED'
  | 'REJECTED';

export interface StoredMessage {
  id?: number;
  packetId: string;
  senderId: string;
  targetId: string;
  type: MsgType;
  priority: Priority;
  timestamp: number;
  payloadText: string;
  encryptedPayload?: string;
  direction: 'INCOMING' | 'OUTGOING';
  status: DeliveryStatus;
  /** GLOBAL_ALERT: HazardCode of the danger zone. */
  subtype?: number;
  /** P2P_DM only: text decrypted on THIS device (payloadText keeps the Base64 ciphertext). */
  plaintext?: string;
  isVerifiedSignature?: boolean;
  lat?: number;
  lon?: number;
}

export interface StoredReport {
  packetId: string;
  senderId: string;
  hazardCode: HazardCode;
  lat: number;
  lon: number;
  timestamp: number;
  description: string;
  status: ReportVerificationStatus;
  confirmations: number;
}

export interface StoredResource {
  id: string;
  name: string;
  district: string;
  code: ResourceCode;
  lat: number;
  lon: number;
  status: ResourceStatus;
  capacityLabel: string;
  updatedAt: number;
}

export interface StoredContact {
  id: string; // e.g. "AEG-XXXX-XXXX"
  name: string;
  boxPublicKeyBase64: string;
  signPublicKeyBase64?: string;
  addedAt: number;
  isDemo?: boolean;
}

export interface OutboundQueueItem {
  packetId: string;
  type: MsgType;
  priority: Priority;
  ttl: number;
  targetId: string;
  rawBytes: Uint8Array;
  createdAt: number;
  attempts: number;
}

export interface SeenPacketRecord {
  packetId: string;
  seenAt: number;
}

export class OmniNodeOfflineDatabase extends Dexie {
  messages!: Table<StoredMessage, number>;
  reports!: Table<StoredReport, string>;
  resources!: Table<StoredResource, string>;
  contacts!: Table<StoredContact, string>;
  outboundQueue!: Table<OutboundQueueItem, string>;
  seenPacketIds!: Table<SeenPacketRecord, string>;

  constructor(dbName = 'aegis-mesh-offline-v1') {
    super(dbName);
    this.version(1).stores({
      messages: '++id, packetId, senderId, targetId, type, timestamp, status',
      reports: 'packetId, hazardCode, status, timestamp, senderId',
      resources: 'id, code, status, district',
      contacts: 'id, name, addedAt',
      outboundQueue: 'packetId, priority, createdAt, type',
      seenPacketIds: 'packetId, seenAt',
    });
  }
}

export const db = new OmniNodeOfflineDatabase();

/**
 * Seeds of the deterministic demo contacts. The same seeds are used by the demo "friend"
 * phones in the shell (components/shell/demoPeers.ts), which hold the matching secret keys,
 * really decrypt DMs and send ACKs back through the mesh.
 */
export const DEMO_CONTACT_SEEDS = [
  { seed: 0x21, name: 'Anna Kowalska (Zespół Medyczny)', nodeId: 'AEG-B8E2-6A35' },
  { seed: 0x42, name: 'Marek Nowak (Wolontariusz Mokotów)', nodeId: 'AEG-4E8F-0B93' },
] as const;

function makeDeterministicDemoContact(seedByte: number, name: string): StoredContact {
  const identity = createDemoIdentity(seedByte);
  return {
    id: identity.senderId,
    name,
    boxPublicKeyBase64: identity.boxPublicKeyBase64,
    signPublicKeyBase64: identity.signPublicKeyBase64,
    addedAt: Date.now(),
    isDemo: true,
  };
}

/**
 * IDs W1–W3 / G1–G2 / S1–S2 / M1 are shared with the Command Center (`command/resources.ts`),
 * so a RESOURCE_UPDATE "W1:DEPLETED" from the Sztab updates the same pin on every citizen map.
 */
export const INITIAL_WARSAW_RESOURCES: Omit<StoredResource, 'updatedAt'>[] = [
  { id: 'W1', name: 'Punkt wody — Politechnika Warszawska', district: 'Śródmieście', code: ResourceCode.WATER, lat: 52.2206, lon: 21.0101, status: 'ACTIVE', capacityLabel: '4 000 L (beczkowóz MPWiK)' },
  { id: 'W2', name: 'Punkt wody — Stadion Narodowy', district: 'Praga-Południe', code: ResourceCode.WATER, lat: 52.2395, lon: 21.0458, status: 'ACTIVE', capacityLabel: '12 000 L (magistrala awaryjna)' },
  { id: 'W3', name: 'Punkt wody — Metro Centrum', district: 'Śródmieście', code: ResourceCode.WATER, lat: 52.231, lon: 21.0105, status: 'LOW', capacityLabel: '600 L (studnia głębinowa)' },
  { id: 'G1', name: 'Agregat — Szpital Banacha (UCK WUM)', district: 'Ochota', code: ResourceCode.GENERATOR, lat: 52.2105, lon: 20.985, status: 'ACTIVE', capacityLabel: '250 kVA (ładowanie medyczne + SOS)' },
  { id: 'G2', name: 'Agregat — Szpital Praski', district: 'Praga-Północ', code: ResourceCode.GENERATOR, lat: 52.251, lon: 21.039, status: 'ACTIVE', capacityLabel: '120 kVA (zasilanie awaryjne)' },
  { id: 'S1', name: 'Schron — Szkoła Podstawowa nr 12', district: 'Mokotów', code: ResourceCode.SHELTER, lat: 52.2005, lon: 21.031, status: 'ACTIVE', capacityLabel: '300 os. (ciepłe posiłki + koce)' },
  { id: 'S2', name: 'Miejsce tymczasowe — Hala Torwar', district: 'Śródmieście', code: ResourceCode.SHELTER, lat: 52.2213, lon: 21.0425, status: 'ACTIVE', capacityLabel: '1 500 os.' },
  { id: 'M1', name: 'Punkt medyczny — Pl. Defilad', district: 'Śródmieście', code: ResourceCode.MEDICAL_POINT, lat: 52.2312, lon: 21.0035, status: 'ACTIVE', capacityLabel: '6 stanowisk triażu' },
];

/** Parses a RESOURCE_UPDATE payload: "W1:DEPLETED" (canonical) or legacy "W1|DEPLETED". */
export function parseResourceUpdate(payloadText: string): { id: string; status: ResourceStatus } | null {
  const [id, status] = payloadText.trim().split(/[:|]/);
  if (!id || !RESOURCE_STATUSES.includes(status as ResourceStatus)) return null;
  return { id, status: status as ResourceStatus };
}

let seedPromise: Promise<void> | null = null;

/**
 * Populates 8 realistic emergency resources in Warsaw and 2 demo contacts
 * on first offline boot. Idempotent: safe to call multiple times.
 */
export async function seedInitialWarsawData(
  database: OmniNodeOfflineDatabase = db
): Promise<void> {
  if (database === db && seedPromise) {
    return seedPromise;
  }

  const runSeed = async () => {
    const existingResources = await database.resources.count();
    if (existingResources === 0) {
      // updatedAt = 0: stan startowy, a nie decyzja Sztabu — każda podpisana aktualizacja go
      // zastępuje, także wysłana, zanim ten telefon pierwszy raz uruchomił aplikację.
      await database.resources.bulkPut(
        INITIAL_WARSAW_RESOURCES.map((res) => ({
          ...res,
          updatedAt: 0,
        }))
      );
    }

    const existingContacts = await database.contacts.count();
    if (existingContacts === 0) {
      const demoContacts: StoredContact[] = DEMO_CONTACT_SEEDS.map((c) =>
        makeDeterministicDemoContact(c.seed, c.name)
      );
      await database.contacts.bulkPut(demoContacts);
    }
  };

  if (database === db) {
    seedPromise = runSeed().finally(() => {
      seedPromise = null;
    });
    return seedPromise;
  }

  return runSeed();
}

async function pruneSeenPacketsIfNeeded(
  database: OmniNodeOfflineDatabase
): Promise<void> {
  const count = await database.seenPacketIds.count();
  if (count <= MAX_SEEN_PACKETS) {
    return;
  }
  const excess = count - MAX_SEEN_PACKETS;
  const oldest = await database.seenPacketIds
    .orderBy('seenAt')
    .limit(excess)
    .primaryKeys();
  if (oldest.length > 0) {
    await database.seenPacketIds.bulkDelete(oldest);
  }
}

/**
 * Checks whether a packetId has already been seen (loop prevention / deduplication).
 */
export async function hasSeenPacket(
  packetId: string,
  database: OmniNodeOfflineDatabase = db
): Promise<boolean> {
  const existing = await database.seenPacketIds.get(packetId);
  return existing !== undefined;
}

/**
 * Persists an incoming decoded packet into IndexedDB with deduplication.
 * Returns true if the packet was newly processed, false if it was a duplicate or rejected.
 */
export async function saveIncomingPacket(
  packet: DecodedPacket,
  database: OmniNodeOfflineDatabase = db
): Promise<boolean> {
  const alreadySeen = await database.seenPacketIds.get(packet.packetId);
  if (alreadySeen) {
    return false;
  }

  // Fail-closed for Command Center packets. Rejected packets are NOT marked as seen: otherwise
  // an attacker who copies the Packet_ID of a genuine alert and floods a forged copy first
  // would make the real alert look like a duplicate.
  if (packet.type === MsgType.GLOBAL_ALERT && packet.isVerifiedSignature !== true) {
    return false;
  }
  if (packet.type === MsgType.RESOURCE_UPDATE && packet.isVerifiedSignature !== true) {
    return false;
  }

  await database.seenPacketIds.put({
    packetId: packet.packetId,
    seenAt: Date.now(),
  });
  await pruneSeenPacketsIfNeeded(database);

  switch (packet.type) {
    case MsgType.GLOBAL_ALERT: {
      await database.messages.add({
        packetId: packet.packetId,
        senderId: packet.senderId,
        targetId: packet.targetId,
        type: packet.type,
        priority: packet.priority,
        timestamp: packet.timestamp,
        payloadText: packet.payloadText,
        direction: 'INCOMING',
        status: 'DELIVERED',
        isVerifiedSignature: packet.isVerifiedSignature,
        lat: packet.lat,
        lon: packet.lon,
        subtype: packet.subtype,
      });
      break;
    }

    case MsgType.HAZARD_REPORT: {
      await database.reports.put({
        packetId: packet.packetId,
        senderId: packet.senderId,
        hazardCode: packet.subtype as HazardCode,
        lat: packet.lat,
        lon: packet.lon,
        timestamp: packet.timestamp,
        description: packet.payloadText,
        status: 'UNVERIFIED',
        confirmations: 1,
      });
      break;
    }

    case MsgType.RESOURCE_UPDATE: {
      // Signed by the Command Center (checked above). Payload "W1:DEPLETED".
      // Konflikt po odzyskaniu sieci: paczki przechowane w bramach (Store & Forward) docierają
      // w dowolnej kolejności. Stan zmienia tylko Sztab, więc porównujemy jego znaczniki czasu:
      // aktualizacja starsza niż zapisany stan jest pomijana (wygrywa najnowsza decyzja Sztabu).
      const update = parseResourceUpdate(packet.payloadText);
      if (update) {
        const current = await database.resources.get(update.id);
        if (current && packet.timestamp >= current.updatedAt) {
          await database.resources.update(update.id, {
            status: update.status,
            updatedAt: packet.timestamp,
          });
        }
      }
      break;
    }

    case MsgType.P2P_DM: {
      await database.messages.add({
        packetId: packet.packetId,
        senderId: packet.senderId,
        targetId: packet.targetId,
        type: packet.type,
        priority: packet.priority,
        timestamp: packet.timestamp,
        payloadText: packet.payloadText,
        direction: 'INCOMING',
        status: 'DELIVERED',
      });
      break;
    }

    case MsgType.ACK: {
      // payloadText carries the acknowledged original packetId (16 hex chars)
      const ackedPacketId = packet.payloadText.trim().toLowerCase();
      if (ackedPacketId) {
        await database.messages
          .where('packetId')
          .equals(ackedPacketId)
          .modify({ status: 'DELIVERED' });
        await database.outboundQueue.delete(ackedPacketId);
      }
      break;
    }
  }

  return true;
}

/**
 * Enqueues an encoded binary packet for Store-and-Forward transmission.
 * Also stores outgoing P2P messages or local hazard reports immediately in local tables.
 */
export async function enqueueOutboundPacket(
  packet: Omit<DecodedPacket, 'rawByteLength'>,
  rawBytes: Uint8Array,
  database: OmniNodeOfflineDatabase = db
): Promise<void> {
  await database.seenPacketIds.put({
    packetId: packet.packetId,
    seenAt: Date.now(),
  });
  await pruneSeenPacketsIfNeeded(database);

  await database.outboundQueue.put({
    packetId: packet.packetId,
    type: packet.type,
    priority: packet.priority,
    ttl: packet.ttl,
    targetId: packet.targetId,
    rawBytes,
    createdAt: Date.now(),
    attempts: 0,
  });

  if (packet.type === MsgType.P2P_DM || packet.type === MsgType.GLOBAL_ALERT) {
    await database.messages.add({
      packetId: packet.packetId,
      senderId: packet.senderId,
      targetId: packet.targetId,
      type: packet.type,
      priority: packet.priority,
      timestamp: packet.timestamp,
      payloadText: packet.payloadText,
      direction: 'OUTGOING',
      status: 'QUEUED',
      isVerifiedSignature: packet.isVerifiedSignature,
      lat: packet.lat,
      lon: packet.lon,
    });
  } else if (packet.type === MsgType.HAZARD_REPORT) {
    await database.reports.put({
      packetId: packet.packetId,
      senderId: packet.senderId,
      hazardCode: packet.subtype as HazardCode,
      lat: packet.lat,
      lon: packet.lon,
      timestamp: packet.timestamp,
      description: packet.payloadText,
      status: 'UNVERIFIED',
      confirmations: 1,
    });
  }
}

/**
 * Returns queued outbound packets sorted by strict QoS Priority (0=CRITICAL -> 3=LOW)
 * and then FIFO creation timestamp.
 */
export async function getPendingOutboundPackets(
  database: OmniNodeOfflineDatabase = db
): Promise<OutboundQueueItem[]> {
  const items = await database.outboundQueue.toArray();
  return items.sort((a, b) => {
    if (a.priority !== b.priority) {
      return a.priority - b.priority;
    }
    return a.createdAt - b.createdAt;
  });
}

export async function markOutboundSent(
  packetId: string,
  database: OmniNodeOfflineDatabase = db
): Promise<void> {
  await database.outboundQueue.delete(packetId);
  await database.messages
    .where('packetId')
    .equals(packetId)
    .modify((msg) => {
      if (msg.status === 'QUEUED') {
        msg.status = 'SENT';
      }
    });
}

/**
 * Returns all active emergency resources (or all resources if includeDepleted=true).
 */
export async function getActiveResources(
  includeDepleted = false,
  database: OmniNodeOfflineDatabase = db
): Promise<StoredResource[]> {
  if (includeDepleted) {
    return database.resources.toArray();
  }
  return database.resources.where('status').equals('ACTIVE').toArray();
}

export async function updateResourceStatus(
  resourceId: string,
  status: ResourceStatus,
  database: OmniNodeOfflineDatabase = db
): Promise<void> {
  await database.resources.update(resourceId, {
    status,
    updatedAt: Math.floor(Date.now() / 1000),
  });
}

/**
 * Returns verified (or corroborated+verified) hazard reports.
 */
export async function getVerifiedReports(
  database: OmniNodeOfflineDatabase = db
): Promise<StoredReport[]> {
  return database.reports.where('status').equals('VERIFIED').toArray();
}

export async function getAllReports(
  database: OmniNodeOfflineDatabase = db
): Promise<StoredReport[]> {
  return database.reports.orderBy('timestamp').reverse().toArray();
}

export async function updateReportStatus(
  packetId: string,
  status: ReportVerificationStatus,
  confirmations?: number,
  database: OmniNodeOfflineDatabase = db
): Promise<void> {
  const patch: Partial<StoredReport> = { status };
  if (confirmations !== undefined) {
    patch.confirmations = confirmations;
  }
  await database.reports.update(packetId, patch);
}

export async function getContacts(
  database: OmniNodeOfflineDatabase = db
): Promise<StoredContact[]> {
  return database.contacts.orderBy('addedAt').toArray();
}

export async function addContact(
  contact: Omit<StoredContact, 'addedAt'>,
  database: OmniNodeOfflineDatabase = db
): Promise<void> {
  await database.contacts.put({
    ...contact,
    addedAt: Date.now(),
  });
}

export async function getMessagesForPeer(
  peerId: string,
  database: OmniNodeOfflineDatabase = db
): Promise<StoredMessage[]> {
  const all = await database.messages
    .where('type')
    .equals(MsgType.P2P_DM)
    .toArray();
  return all
    .filter((m) => m.senderId === peerId || m.targetId === peerId)
    .sort((a, b) => a.timestamp - b.timestamp);
}

export async function getActiveGlobalAlerts(
  database: OmniNodeOfflineDatabase = db
): Promise<StoredMessage[]> {
  const alerts = await database.messages
    .where('type')
    .equals(MsgType.GLOBAL_ALERT)
    .sortBy('timestamp');
  return alerts.reverse();
}
