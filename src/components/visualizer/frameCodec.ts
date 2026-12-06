// OMNI-BIN-v1 helpers for the UI (byte counters, packet ids, hex inspector, JSON comparison).
//
// Merge note: this file used to contain Agent 4's *fallback* encoder/decoder. After the merge the
// only codec is Agent 1's `src/protocol/packetCodec.ts` (wired in `shell/integrations.ts`), so the
// duplicate encoder — which also disagreed on Sender_ID packing and DM trailers — was removed.

import nacl from 'tweetnacl';
import { type DecodedPacket, HazardCode, MsgType, Priority, ResourceCode } from '../../shared/contracts';
import { HEADER_LEN, MAX_PAYLOAD_LEN, SIGNATURE_LEN, isSignedType } from '../../shared/protocolLimits';

export const HEADER_BYTES = HEADER_LEN;
/** Per-type payload limits (shared with the codec and the mesh router). */
export const MAX_PAYLOAD_BYTES_BY_TYPE = MAX_PAYLOAD_LEN;
export const BROADCAST_ID = 'BROADCAST';

const enc = new TextEncoder();

/** Expected trailer length: 64 B Ed25519 for Command Center packets, otherwise 0 (DM MAC lives inside the NaCl box). */
export function authLengthFor(type: MsgType): number {
  return isSignedType(type) ? SIGNATURE_LEN : 0;
}

export function utf8Length(s: string): number {
  return enc.encode(s).length;
}

/** Truncate a string so its UTF-8 encoding fits into `maxBytes` (never splits a code point). */
export function truncateUtf8(s: string, maxBytes: number): string {
  if (utf8Length(s) <= maxBytes) return s;
  let out = '';
  for (const ch of s) {
    if (utf8Length(out + ch) > maxBytes) break;
    out += ch;
  }
  return out;
}

export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** 64-bit packet id = truncated SHA-512(sender | timestamp | payload | nonce). */
export function makePacketId(senderId: string, timestamp: number, payload: string): string {
  const nonce = toHex(nacl.randomBytes(8));
  return toHex(nacl.hash(enc.encode(`${senderId}|${timestamp}|${payload}|${nonce}`)).slice(0, 8));
}

/** Field map used by the hex inspector to colour the frame. */
export const FRAME_FIELDS: Array<{ name: string; offset: number; size: number | 'payload' | 'auth'; color: string }> = [
  { name: 'Ver/Type', offset: 0, size: 1, color: '#f472b6' },
  { name: 'Prio/TTL', offset: 1, size: 1, color: '#fb923c' },
  { name: 'Packet_ID', offset: 2, size: 8, color: '#facc15' },
  { name: 'Sender_ID', offset: 10, size: 6, color: '#4ade80' },
  { name: 'Target_ID', offset: 16, size: 6, color: '#2dd4bf' },
  { name: 'Timestamp', offset: 22, size: 4, color: '#38bdf8' },
  { name: 'Lat', offset: 26, size: 4, color: '#818cf8' },
  { name: 'Lon', offset: 30, size: 4, color: '#a78bfa' },
  { name: 'Subtype', offset: 34, size: 1, color: '#e879f9' },
  { name: 'Len', offset: 35, size: 1, color: '#f87171' },
  { name: 'Payload', offset: 36, size: 'payload', color: '#e2e8f0' },
  { name: 'Podpis Ed25519', offset: -1, size: 'auth', color: '#94a3b8' },
];

/** Size the same packet would have as a "typical" verbose JSON message (what a naive app would send). */
export function jsonEquivalent(p: DecodedPacket, auth?: Uint8Array): string {
  const authLen = authLengthFor(p.type);
  const obj: Record<string, unknown> = {
    protocolVersion: p.version,
    messageType: MsgType[p.type],
    priority: Priority[p.priority],
    timeToLive: p.ttl,
    packetId: p.packetId,
    senderId: p.senderId,
    targetId: p.targetId,
    timestamp: new Date(p.timestamp * 1000).toISOString(),
    location: { latitude: Number(p.lat.toFixed(6)), longitude: Number(p.lon.toFixed(6)) },
    category: HazardCode[p.subtype] ?? ResourceCode[p.subtype] ?? p.subtype,
    payload: p.payloadText,
  };
  if (authLen && auth?.length) {
    obj.signature = btoa(String.fromCharCode(...auth));
  }
  return JSON.stringify(obj);
}
