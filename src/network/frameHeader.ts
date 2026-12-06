/**
 * Router-level view of an OMNI-BIN-v1 frame (see AGENTS.md, Section 3).
 *
 * The full encoder/decoder (payload, crypto, signatures) belongs to Agent 1 in
 * `src/protocol/packetCodec.ts`. A relay only needs to read the fixed 36-byte header
 * and rewrite byte 1 (Priority & TTL) — relays MUST NOT touch any other byte.
 *
 * Conventions: big-endian multi-byte integers, bit 0 = LSB.
 *   byte0 = (MsgType << 4) | Version
 *   byte1 = (TTL << 2) | Priority
 */
import { MsgType, type Priority } from '../shared/contracts';
import {
  OMNINODE_VERSION,
  ALLOWED_TRAILERS,
  HEADER_LEN,
  MAX_FRAME_LEN,
  MAX_PAYLOAD_LEN,
  MAX_TTL,
  SIGNATURE_LEN,
} from '../shared/protocolLimits';

// Limits live in src/shared/protocolLimits.ts (one table for codec, router and UI);
// re-exported here so existing imports keep working.
export { OMNINODE_VERSION, HEADER_LEN, MAX_FRAME_LEN, MAX_PAYLOAD_LEN, MAX_TTL, SIGNATURE_LEN };
export const BROADCAST_HEX = 'ffffffffffff';

export interface FrameHeader {
  version: number;
  type: MsgType;
  priority: Priority;
  ttl: number;
  /** 16 hex chars (64-bit Packet_ID). */
  packetId: string;
  /** 12 hex chars (48-bit Sender_ID). */
  senderHex: string;
  /** 12 hex chars (48-bit Target_ID). */
  targetHex: string;
  isBroadcast: boolean;
  /** Unix seconds. */
  timestamp: number;
  payloadLen: number;
  /** Total frame length implied by the header with the type's default trailer (header + payload + trailer). */
  expectedLength: number;
}

export type FrameValidation =
  | { ok: true; header: FrameHeader }
  | { ok: false; reason: string };

export function bytesToHex(bytes: Uint8Array, start = 0, end = bytes.length): string {
  let out = '';
  for (let i = start; i < end; i++) out += bytes[i].toString(16).padStart(2, '0');
  return out;
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  if (clean.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(clean)) {
    throw new Error('Invalid hex string');
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.substr(i * 2, 2), 16);
  return out;
}

function trailerLen(type: MsgType): number {
  return type === MsgType.GLOBAL_ALERT ? SIGNATURE_LEN : 0;
}

function allowedTrailers(type: MsgType): readonly number[] {
  return ALLOWED_TRAILERS[type] ?? [0];
}

/** Reads the header without validating the frame length. Throws on frames shorter than the header. */
export function parseFrameHeader(frame: Uint8Array): FrameHeader {
  if (frame.length < HEADER_LEN) throw new Error(`Frame too short: ${frame.length} B`);
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  const b0 = frame[0];
  const b1 = frame[1];
  const type = (b0 >> 4) as MsgType;
  const payloadLen = frame[35];
  const targetHex = bytesToHex(frame, 16, 22);
  return {
    version: b0 & 0x0f,
    type,
    priority: (b1 & 0x03) as Priority,
    ttl: b1 >> 2,
    packetId: bytesToHex(frame, 2, 10),
    senderHex: bytesToHex(frame, 10, 16),
    targetHex,
    isBroadcast: targetHex === BROADCAST_HEX,
    timestamp: view.getUint32(22, false),
    payloadLen,
    expectedLength: HEADER_LEN + payloadLen + trailerLen(type),
  };
}

export function validateFrame(frame: Uint8Array): FrameValidation {
  if (!(frame instanceof Uint8Array)) return { ok: false, reason: 'Frame is not a Uint8Array' };
  if (frame.length < HEADER_LEN) return { ok: false, reason: `Frame shorter than header (${frame.length} B)` };
  if (frame.length > MAX_FRAME_LEN) return { ok: false, reason: `Frame exceeds ${MAX_FRAME_LEN} B (${frame.length} B)` };
  const header = parseFrameHeader(frame);
  if (header.version !== OMNINODE_VERSION) return { ok: false, reason: `Unsupported version ${header.version}` };
  if (!(header.type in MAX_PAYLOAD_LEN)) return { ok: false, reason: `Unknown MsgType 0x${header.type.toString(16)}` };
  if (header.payloadLen > MAX_PAYLOAD_LEN[header.type]) {
    return { ok: false, reason: `Payload_Len ${header.payloadLen} exceeds limit ${MAX_PAYLOAD_LEN[header.type]} for type ${MsgType[header.type]}` };
  }
  const trailer = frame.length - HEADER_LEN - header.payloadLen;
  const allowed = allowedTrailers(header.type);
  if (!allowed.includes(trailer)) {
    const implied = allowed.map((t) => HEADER_LEN + header.payloadLen + t).join(' or ');
    return { ok: false, reason: `Length mismatch: header implies ${implied} B, got ${frame.length} B` };
  }
  header.expectedLength = frame.length;
  return { ok: true, header };
}

/** Returns a copy of the frame with byte 1 rewritten to the given TTL (priority preserved). */
export function withTtl(frame: Uint8Array, ttl: number): Uint8Array {
  if (!Number.isInteger(ttl) || ttl < 0 || ttl > MAX_TTL) throw new Error(`Invalid TTL ${ttl}`);
  const copy = frame.slice();
  copy[1] = (ttl << 2) | (frame[1] & 0x03);
  return copy;
}

export function readPriority(frame: Uint8Array): Priority {
  return (frame[1] & 0x03) as Priority;
}

export function readPacketId(frame: Uint8Array): string {
  return bytesToHex(frame, 2, 10);
}
