import nacl from 'tweetnacl';
import naclUtil from 'tweetnacl-util';
import { type DecodedPacket, MsgType, Priority } from '../shared/contracts';
import {
  ALLOWED_TRAILERS,
  HEADER_LEN,
  MAX_DM_PLAINTEXT,
  MAX_FRAME_LEN,
  MAX_PAYLOAD_LEN,
  SIGNATURE_LEN,
  isSignedType,
} from '../shared/protocolLimits';
import { signFrame, verifyFrame } from './crypto';

export const PROTOCOL_VERSION = 0x1;
export const HEADER_SIZE = HEADER_LEN;
/** Largest per-type payload (P2P_DM). Use `MAX_PAYLOAD_LEN[type]` for a specific type. */
export const MAX_PAYLOAD_BYTES = MAX_PAYLOAD_LEN[MsgType.P2P_DM];
/**
 * UTF-8 plaintext cap for NaCl box P2P messages. DMs travel as RAW bytes
 * (24 B nonce || box), not Base64 — 25% less airtime than the first version of the codec.
 */
export const MAX_P2P_PLAINTEXT_BYTES = MAX_DM_PLAINTEXT;
export const MAC_SIZE = 16;
export const SIGNATURE_SIZE = SIGNATURE_LEN;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

/**
 * Generates a 16-char hex (64-bit) packet ID using truncated SHA-512 (`nacl.hash`)
 * over the provided seed or 32 random bytes.
 */
export function generatePacketId(seed?: string): string {
  const input = seed !== undefined ? textEncoder.encode(seed) : nacl.randomBytes(32);
  const digest = nacl.hash(input);
  return bytesToHex(digest.subarray(0, 8));
}

/**
 * Deterministically computes a 64-bit packet ID from sender, timestamp, and payload.
 */
export function computePacketId(
  senderId: string,
  timestamp: number,
  payloadText: string
): string {
  return generatePacketId(`${senderId}|${timestamp}|${payloadText}`);
}

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

function hexToBytes(hex: string, expectedBytes: number): Uint8Array {
  const clean = hex.replace(/[^0-9a-fA-F]/g, '').padStart(expectedBytes * 2, '0').slice(0, expectedBytes * 2);
  const out = new Uint8Array(expectedBytes);
  for (let i = 0; i < expectedBytes; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

const NODE_PREFIX_TO_TAG: Record<string, number> = {
  AEG: 0x01,
  CMD: 0x02,
  GW: 0x03,
};

const TAG_TO_NODE_PREFIX: Record<number, string> = {
  0x01: 'AEG',
  0x02: 'CMD',
  0x03: 'GW',
};

/**
 * Encodes a node/user ID into 6 bytes:
 * - "BROADCAST" -> 0xFFFFFFFFFFFF
 * - "AEG-XXXX-XXXX" -> [0xAE, 0x01, b0, b1, b2, b3]
 * - "CMD-XXXX-XXXX" -> [0xAE, 0x02, b0, b1, b2, b3]
 * - "GW-XXXX-XXXX"  -> [0xAE, 0x03, b0, b1, b2, b3]
 * - 12-char hex -> 6 raw bytes
 * - Other short ASCII -> UTF-8 padded/truncated to 6 bytes
 */
export function encodeNodeId(id: string): Uint8Array {
  const normalized = id.trim().toUpperCase();
  if (normalized === 'BROADCAST' || normalized === 'ALL' || normalized === '0XFFFFFFFFFFFF') {
    return new Uint8Array([0xff, 0xff, 0xff, 0xff, 0xff, 0xff]);
  }

  const prefixedMatch = /^(AEG|CMD|GW)-([0-9A-F]{4})-([0-9A-F]{4})$/.exec(normalized);
  if (prefixedMatch) {
    const tag = NODE_PREFIX_TO_TAG[prefixedMatch[1]];
    const hexPart = prefixedMatch[2] + prefixedMatch[3];
    const raw = hexToBytes(hexPart, 4);
    return new Uint8Array([0xae, tag, raw[0], raw[1], raw[2], raw[3]]);
  }

  if (/^[0-9A-F]{12}$/.test(normalized)) {
    return hexToBytes(normalized, 6);
  }

  const out = new Uint8Array(6);
  const encoded = textEncoder.encode(id.trim());
  out.set(encoded.subarray(0, 6));
  return out;
}

/**
 * Decodes 6 bytes back into a human-readable node/user ID.
 */
export function decodeNodeId(bytes: Uint8Array): string {
  if (bytes.length < 6) {
    throw new Error(`Expected 6 bytes for node ID, got ${bytes.length}`);
  }
  if (
    bytes[0] === 0xff &&
    bytes[1] === 0xff &&
    bytes[2] === 0xff &&
    bytes[3] === 0xff &&
    bytes[4] === 0xff &&
    bytes[5] === 0xff
  ) {
    return 'BROADCAST';
  }

  if (bytes[0] === 0xae && bytes[1] in TAG_TO_NODE_PREFIX) {
    const prefix = TAG_TO_NODE_PREFIX[bytes[1]];
    const part1 = bytesToHex(bytes.subarray(2, 4)).toUpperCase();
    const part2 = bytesToHex(bytes.subarray(4, 6)).toUpperCase();
    return `${prefix}-${part1}-${part2}`;
  }

  // Check if printable ASCII (zero-padded)
  let isAscii = true;
  let end = 6;
  for (let i = 0; i < 6; i++) {
    if (bytes[i] === 0) {
      end = i;
      for (let j = i; j < 6; j++) {
        if (bytes[j] !== 0) {
          isAscii = false;
          break;
        }
      }
      break;
    }
    if (bytes[i] < 0x20 || bytes[i] > 0x7e) {
      isAscii = false;
      break;
    }
  }
  if (isAscii && end > 0) {
    return textDecoder.decode(bytes.subarray(0, end));
  }

  return bytesToHex(bytes.subarray(0, 6)).toUpperCase();
}

/**
 * Truncates UTF-8 bytes cleanly without splitting multi-byte characters.
 */
function encodeUtf8Bounded(text: string, maxBytes: number): Uint8Array {
  const raw = textEncoder.encode(text);
  if (raw.length <= maxBytes) {
    return raw;
  }
  let cut = maxBytes;
  // Back up if we landed in the middle of a UTF-8 continuation byte (10xxxxxx)
  while (cut > 0 && (raw[cut] & 0xc0) === 0x80) {
    cut--;
  }
  return raw.subarray(0, cut);
}

function encodePayload(type: MsgType, payloadText: string): Uint8Array {
  const limit = MAX_PAYLOAD_LEN[type] ?? MAX_PAYLOAD_BYTES;
  if (type === MsgType.P2P_DM) {
    let raw: Uint8Array;
    try {
      raw = naclUtil.decodeBase64(payloadText);
    } catch {
      throw new TypeError('P2P_DM payloadText must be Base64 (nonce || NaCl box) from encryptP2PMessage()');
    }
    if (raw.length > limit) {
      throw new RangeError(
        `Encrypted P2P_DM payload exceeds ${limit} bytes (${raw.length} bytes). Keep plaintext <= ${MAX_P2P_PLAINTEXT_BYTES} UTF-8 bytes.`
      );
    }
    return raw;
  }
  if (type === MsgType.ACK) {
    const hex = payloadText.trim();
    if (!/^[0-9a-fA-F]{16}$/.test(hex)) {
      throw new TypeError('ACK payloadText must be the 16-hex-char Packet_ID being acknowledged');
    }
    return hexToBytes(hex, 8);
  }
  return encodeUtf8Bounded(payloadText, limit);
}

function decodePayload(type: MsgType, bytes: Uint8Array): string {
  if (type === MsgType.P2P_DM) return naclUtil.encodeBase64(bytes);
  if (type === MsgType.ACK) return bytesToHex(bytes);
  return textDecoder.decode(bytes);
}

/** Truncates a string so that its UTF-8 form fits the per-type payload limit. */
export function fitPayloadText(type: MsgType, text: string): string {
  if (type === MsgType.P2P_DM || type === MsgType.ACK) return text;
  return textDecoder.decode(encodeUtf8Bounded(text, MAX_PAYLOAD_LEN[type] ?? MAX_PAYLOAD_BYTES));
}

/** UTF-8 byte length of a string (for live byte counters in the UI). */
export function utf8ByteLength(text: string): number {
  return textEncoder.encode(text).length;
}

/**
 * Encodes and signs a Command Center packet (GLOBAL_ALERT / RESOURCE_UPDATE):
 * signature = Ed25519 over the frame with byte 1 (Prio/TTL) masked — see crypto.signFrame.
 */
export function encodeSignedPacket(packet: EncodePacketInput, secretKey?: Uint8Array): Uint8Array {
  const body = encodeFrameInternal(packet, undefined, false);
  const sig = signFrame(body, secretKey);
  const out = new Uint8Array(body.length + sig.length);
  out.set(body, 0);
  out.set(sig, body.length);
  if (out.length > MAX_FRAME_LEN) throw new RangeError(`Frame exceeds ${MAX_FRAME_LEN} B (${out.length} B)`);
  return out;
}

export type EncodePacketInput = Omit<DecodedPacket, 'rawByteLength'>;

/**
 * Encodes a packet into the OMNI-BIN-v1 binary format.
 *
 * Layout:
 * - Offset 0  (1B): Version (bits 0-3) | MsgType (bits 4-7)
 * - Offset 1  (1B): Priority (bits 0-1) | TTL (bits 2-7)
 * - Offset 2  (8B): Packet_ID (64-bit hash)
 * - Offset 10 (6B): Sender_ID (48-bit fingerprint)
 * - Offset 16 (6B): Target_ID (48-bit fingerprint or 0xFFFFFFFFFFFF)
 * - Offset 22 (4B): Timestamp (uint32 Unix seconds)
 * - Offset 26 (4B): Latitude * 1e6 (int32)
 * - Offset 30 (4B): Longitude * 1e6 (int32)
 * - Offset 34 (1B): Subtype/Code (uint8)
 * - Offset 35 (1B): Payload_Len (uint8, per-type limit — see shared/protocolLimits.ts)
 * - Offset 36 (NB): Payload — UTF-8 text; P2P_DM = raw nonce||box (payloadText is Base64);
 *                   ACK = raw 8 B Packet_ID (payloadText is 16 hex chars)
 * - Offset 36+N (0 | 64B): Ed25519 signature (GLOBAL_ALERT, signed RESOURCE_UPDATE)
 */
export function encodePacket(
  packet: EncodePacketInput,
  signatureOrMac?: Uint8Array
): Uint8Array {
  return encodeFrameInternal(packet, signatureOrMac, true);
}

function encodeFrameInternal(
  packet: EncodePacketInput,
  signatureOrMac: Uint8Array | undefined,
  checkTrailer: boolean
): Uint8Array {
  const version = (packet.version ?? PROTOCOL_VERSION) & 0x0f;
  const msgType = packet.type & 0x0f;
  const priority = packet.priority & 0x03;
  const ttl = Math.max(0, Math.min(63, Math.floor(packet.ttl))) & 0x3f;

  const payloadBytes = encodePayload(packet.type, packet.payloadText ?? '');
  const authLen = signatureOrMac ? signatureOrMac.length : 0;
  const allowed = ALLOWED_TRAILERS[packet.type as MsgType];
  // 0 is always accepted by the encoder (e.g. building an unsigned alert to test fail-closed
  // verification); the router (frameHeader.validateFrame) is strict.
  if (checkTrailer && authLen > 0 && allowed && !allowed.includes(authLen)) {
    throw new Error(
      `Invalid trailer for ${MsgType[packet.type]}: ${authLen} B (allowed: ${allowed.join(' / ')} B)`
    );
  }
  const totalLen = HEADER_SIZE + payloadBytes.length + authLen;
  if (totalLen > MAX_FRAME_LEN) {
    throw new RangeError(`Frame exceeds ${MAX_FRAME_LEN} B (${totalLen} B)`);
  }

  const buffer = new Uint8Array(totalLen);
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);

  // Byte 0: Version (bits 0-3) + MsgType (bits 4-7)
  view.setUint8(0, (msgType << 4) | version);
  // Byte 1: Priority (bits 0-1) + TTL (bits 2-7)
  view.setUint8(1, (ttl << 2) | priority);

  // Bytes 2..9: Packet_ID (8B)
  const packetIdBytes = hexToBytes(packet.packetId || generatePacketId(), 8);
  buffer.set(packetIdBytes, 2);

  // Bytes 10..15: Sender_ID (6B)
  buffer.set(encodeNodeId(packet.senderId), 10);

  // Bytes 16..21: Target_ID (6B)
  buffer.set(encodeNodeId(packet.targetId), 16);

  // Bytes 22..25: Timestamp (4B uint32)
  view.setUint32(22, Math.floor(packet.timestamp) >>> 0, false);

  // Bytes 26..29: Latitude * 1e6 (4B int32)
  view.setInt32(26, Math.round(packet.lat * 1e6), false);

  // Bytes 30..33: Longitude * 1e6 (4B int32)
  view.setInt32(30, Math.round(packet.lon * 1e6), false);

  // Byte 34: Subtype (1B)
  view.setUint8(34, packet.subtype & 0xff);

  // Byte 35: Payload_Len (1B)
  view.setUint8(35, payloadBytes.length);

  // Bytes 36..36+N: Payload
  if (payloadBytes.length > 0) {
    buffer.set(payloadBytes, HEADER_SIZE);
  }

  // Trailing Auth_Tag / Sig
  if (signatureOrMac && authLen > 0) {
    buffer.set(signatureOrMac, HEADER_SIZE + payloadBytes.length);
  }

  return buffer;
}

export interface DecodedPacketWithAuth extends DecodedPacket {
  authTagOrSig?: Uint8Array;
}

/**
 * Decodes an OMNI-BIN-v1 binary buffer back into a DecodedPacket.
 */
export function decodePacket(buffer: Uint8Array): DecodedPacketWithAuth {
  if (buffer.byteLength < HEADER_SIZE) {
    throw new Error(`Buffer too short: ${buffer.byteLength} bytes (minimum ${HEADER_SIZE} bytes)`);
  }

  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);

  const b0 = view.getUint8(0);
  const version = b0 & 0x0f;
  const type = ((b0 >> 4) & 0x0f) as MsgType;

  const b1 = view.getUint8(1);
  const priority = (b1 & 0x03) as Priority;
  const ttl = (b1 >> 2) & 0x3f;

  const packetId = bytesToHex(buffer.subarray(2, 10));
  const senderId = decodeNodeId(buffer.subarray(10, 16));
  const targetId = decodeNodeId(buffer.subarray(16, 22));
  const timestamp = view.getUint32(22, false);
  const lat = view.getInt32(26, false) / 1e6;
  const lon = view.getInt32(30, false) / 1e6;
  const subtype = view.getUint8(34);
  const payloadLen = view.getUint8(35);

  const payloadEnd = HEADER_SIZE + payloadLen;
  if (buffer.byteLength < payloadEnd) {
    throw new Error(
      `Truncated payload: expected at least ${payloadEnd} bytes, got ${buffer.byteLength}`
    );
  }

  const payloadText = decodePayload(type, buffer.subarray(HEADER_SIZE, payloadEnd));
  const remaining = buffer.byteLength - payloadEnd;

  let authTagOrSig: Uint8Array | undefined;
  if (remaining > 0) {
    const allowed = ALLOWED_TRAILERS[type] ?? [0, MAC_SIZE, SIGNATURE_SIZE];
    if (!allowed.includes(remaining)) {
      throw new Error(
        `Invalid trailing auth/signature length for type ${type}: ${remaining} bytes (allowed: ${allowed.join(' / ')})`
      );
    }
    authTagOrSig = buffer.slice(payloadEnd);
  }

  let isVerifiedSignature: boolean | undefined;
  if (isSignedType(type)) {
    // Fail-closed: unsigned or forged Command Center packets are marked unverified.
    isVerifiedSignature =
      authTagOrSig?.byteLength === SIGNATURE_SIZE ? verifyFrame(buffer) : false;
  }

  return {
    version,
    type,
    priority,
    ttl,
    packetId,
    senderId,
    targetId,
    timestamp,
    lat,
    lon,
    subtype,
    payloadText,
    rawByteLength: buffer.byteLength,
    isVerifiedSignature,
    authTagOrSig,
  };
}

/**
 * Estimates the equivalent JSON payload size in bytes for bandwidth comparison
 * against OMNI-BIN-v1 binary frames (demonstrating 85%+ reduction over LoRa).
 */
export function estimateJsonSize(packet: EncodePacketInput | DecodedPacket): number {
  const jsonObj = {
    version: packet.version,
    type: MsgType[packet.type] ?? packet.type,
    priority: Priority[packet.priority] ?? packet.priority,
    ttl: packet.ttl,
    packetId: packet.packetId,
    senderId: packet.senderId,
    targetId: packet.targetId,
    timestamp: packet.timestamp,
    lat: packet.lat,
    lon: packet.lon,
    subtype: packet.subtype,
    payloadText: packet.payloadText,
  };
  return textEncoder.encode(JSON.stringify(jsonObj)).byteLength;
}

/**
 * Computes Semtech LoRa Time-on-Air (ms) using standard SX126x/SX127x equations.
 * Defaults: SF9, BW 125 kHz, preamble 8, explicit header, CRC on, CR 4/5.
 */
export function estimateLoRaAirtimeMs(
  payloadBytes: number,
  spreadingFactor: 7 | 8 | 9 | 10 | 11 | 12 = 9,
  bandwidthHz = 125000
): number {
  const tSymMs = (Math.pow(2, spreadingFactor) / bandwidthHz) * 1000;
  const tPreambleMs = (8 + 4.25) * tSymMs;
  const de = spreadingFactor >= 11 ? 1 : 0; // Low Data Rate Optimize for SF11/SF12 @ 125 kHz
  const codingRate = 1; // CR 4/5 -> 1
  const payloadSymbNb =
    8 +
    Math.max(
      Math.ceil(
        (8 * payloadBytes - 4 * spreadingFactor + 28 + 16 - 20 * 0) /
          (4 * (spreadingFactor - 2 * de))
      ) *
        (codingRate + 4),
      0
    );
  const tPayloadMs = payloadSymbNb * tSymMs;
  return Math.round((tPreambleMs + tPayloadMs) * 100) / 100;
}
