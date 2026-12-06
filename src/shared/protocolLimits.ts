// src/shared/protocolLimits.ts — OMNI-BIN-v1 framing limits shared by ALL layers
// (Agent 1 codec, Agent 2 router/validator, Agent 3/4 UI counters).
//
// Added during the merge: before, each agent had its own numbers (codec: 180 B for every type,
// router: per-type limits from AGENTS.md §3, UI: 180 B), so frames accepted by the browser
// codec were rejected by the router. One table, one source of truth.
// `contracts.ts` stays untouched (team rule) — this file only adds constants.

import { MsgType } from './contracts';

export const OMNINODE_VERSION = 0x1;
export const HEADER_LEN = 36;
export const MAX_FRAME_LEN = 255;
export const SIGNATURE_LEN = 64;
export const MAX_TTL = 63;
export const DEFAULT_TTL = 5;

/** Max Payload_Len per type (AGENTS.md §3, "Per-type payload layout and limits"). */
export const MAX_PAYLOAD_LEN: Record<MsgType, number> = {
  [MsgType.GLOBAL_ALERT]: 150, // UTF-8 alert text, + 64 B Ed25519 signature
  [MsgType.HAZARD_REPORT]: 64, // short UTF-8 note
  [MsgType.RESOURCE_UPDATE]: 32, // "<ID>:<STATUS>", + 64 B Ed25519 signature (Sztab)
  [MsgType.P2P_DM]: 210, // raw 24 B nonce || NaCl box (16 B MAC + ≤170 B plaintext)
  [MsgType.ACK]: 8, // raw 8 B Packet_ID of the acknowledged packet
};

/** Max UTF-8 plaintext of an encrypted DM: 210 − 24 B nonce − 16 B Poly1305 MAC. */
export const MAX_DM_PLAINTEXT = MAX_PAYLOAD_LEN[MsgType.P2P_DM] - 24 - 16;

/**
 * Allowed trailer (signature) lengths per type. Packets issued by the Command Center
 * (alerts and resource updates) carry a 64 B Ed25519 signature; RESOURCE_UPDATE may also be
 * unsigned (e.g. relayed from a field volunteer) — clients then treat it as unverified.
 * DMs need no trailer: the Poly1305 MAC is already inside the NaCl box.
 */
export const ALLOWED_TRAILERS: Record<MsgType, readonly number[]> = {
  [MsgType.GLOBAL_ALERT]: [SIGNATURE_LEN],
  [MsgType.HAZARD_REPORT]: [0],
  [MsgType.RESOURCE_UPDATE]: [0, SIGNATURE_LEN],
  [MsgType.P2P_DM]: [0],
  [MsgType.ACK]: [0],
};

/** Types whose 64 B trailer is a Command Center Ed25519 signature. */
export function isSignedType(type: MsgType): boolean {
  return type === MsgType.GLOBAL_ALERT || type === MsgType.RESOURCE_UPDATE;
}
