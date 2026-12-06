// Integration ports — the place where Agent 4's shell touches Agent 1's protocol modules.
//
// Before the merge this file auto-detected the other agents' files with `import.meta.glob` and
// fell back to Agent 4's own codec/key when they were missing. In the merged repo the modules
// always exist, so they are imported directly (type-checked, no silent fallback that would
// produce frames incompatible with the router).

import type { DecodedPacket } from '../../shared/contracts';
import { isSignedType } from '../../shared/protocolLimits';
import { COMMAND_CENTER_PUBLIC_KEY, verifyFrame } from '../../protocol/crypto';
import { decodePacket, encodePacket, encodeSignedPacket } from '../../protocol/packetCodec';

type PacketInput = Omit<DecodedPacket, 'rawByteLength'>;

/* ------------------------------------------------------------------ codec */

export const codec = {
  source: 'AGENT-1 packetCodec.ts',
  /** Encodes a packet; Command Center types (alert, resource update) are signed automatically. */
  encode(p: PacketInput): Uint8Array {
    return isSignedType(p.type) ? encodeSignedPacket(p) : encodePacket(p);
  },
  /** Encodes WITHOUT signing (used e.g. by the "spoofed alert" attack demo). */
  encodeUnsigned(p: PacketInput, trailer?: Uint8Array): Uint8Array {
    return encodePacket(p, trailer);
  },
  decode(bytes: Uint8Array): DecodedPacket {
    return decodePacket(bytes);
  },
};

/* ----------------------------------------------------------------- signer */

export const signer = {
  source: 'AGENT-1 crypto.ts (Ed25519, podpis całej ramki z maską TTL)',
  publicKeyHex: Array.from(COMMAND_CENTER_PUBLIC_KEY, (b) => b.toString(16).padStart(2, '0')).join(''),
  /** Verifies the 64 B Ed25519 trailer of a complete frame (TTL-independent). */
  verifyFrame(bytes: Uint8Array): boolean {
    return verifyFrame(bytes);
  },
};

export const integrationStatus = () => ({
  codec: codec.source,
  signer: signer.source,
  citizen: 'AGENT-3 CitizenView.tsx + shell/useCitizenBridge.ts',
});
