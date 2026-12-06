import { describe, it } from 'node:test';
import { expect } from '../../test/expect';
import nacl from 'tweetnacl';
import {
  computePacketId,
  decodePacket,
  encodePacket,
  encodeSignedPacket,
  estimateJsonSize,
  estimateLoRaAirtimeMs,
  generatePacketId,
  HEADER_SIZE,
  MAX_PAYLOAD_BYTES,
  MAX_P2P_PLAINTEXT_BYTES,
  SIGNATURE_SIZE,
} from '../packetCodec';
import {
  HazardCode,
  MsgType,
  Priority,
} from '../../shared/contracts';
import {
  COMMAND_CENTER_ID,
  createIdentity,
  decryptP2PMessage,
  encryptP2PMessage,
  signFrame,
} from '../crypto';
import { validateFrame, withTtl } from '../../network/frameHeader';
import { MAX_PAYLOAD_LEN } from '../../shared/protocolLimits';

describe('packetCodec (OMNI-BIN-v1)', () => {
  it('encodes and decodes a HAZARD_REPORT packet losslessly', () => {
    const packetId = generatePacketId('test-seed');
    const input = {
      version: 1,
      type: MsgType.HAZARD_REPORT,
      priority: Priority.HIGH,
      ttl: 5,
      packetId,
      senderId: 'AEG-7F9A-3C12',
      targetId: 'BROADCAST',
      timestamp: 1796500000,
      lat: 52.229676,
      lon: 21.012229,
      subtype: HazardCode.FLOOD,
      payloadText: 'Zalana ul. Czerniakowska',
    };

    const encoded = encodePacket(input);
    expect(encoded.byteLength).toBe(HEADER_SIZE + new TextEncoder().encode(input.payloadText).length);

    const decoded = decodePacket(encoded);
    expect(decoded.version).toBe(1);
    expect(decoded.type).toBe(MsgType.HAZARD_REPORT);
    expect(decoded.priority).toBe(Priority.HIGH);
    expect(decoded.ttl).toBe(5);
    expect(decoded.packetId).toBe(packetId);
    expect(decoded.senderId).toBe('AEG-7F9A-3C12');
    expect(decoded.targetId).toBe('BROADCAST');
    expect(decoded.timestamp).toBe(1796500000);
    expect(decoded.lat).toBeCloseTo(52.229676, 6);
    expect(decoded.lon).toBeCloseTo(21.012229, 6);
    expect(decoded.subtype).toBe(HazardCode.FLOOD);
    expect(decoded.payloadText).toBe('Zalana ul. Czerniakowska');
    expect(decoded.rawByteLength).toBe(encoded.byteLength);
  });

  it('signs GLOBAL_ALERT frames (64 B) and carries DMs as raw NaCl box bytes (no extra MAC trailer)', () => {
    const alertBuf = encodeSignedPacket({
      version: 1,
      type: MsgType.GLOBAL_ALERT,
      priority: Priority.CRITICAL,
      ttl: 7,
      packetId: '0123456789abcdef',
      senderId: 'CMD-01',
      targetId: 'BROADCAST',
      timestamp: 1796501000,
      lat: 52.23,
      lon: 21.02,
      subtype: HazardCode.FLOOD,
      payloadText: 'EWAKUACJA: Zalanie Wisłostrady',
    });

    const decodedAlert = decodePacket(alertBuf);
    expect(decodedAlert.authTagOrSig?.byteLength).toBe(SIGNATURE_SIZE);
    expect(decodedAlert.senderId).toBe('CMD-01');
    expect(decodedAlert.isVerifiedSignature).toBe(true);

    const alice = createIdentity();
    const bob = createIdentity();
    const cipher = encryptP2PMessage('Jestem przy punkcie wody', bob.boxPublicKeyBase64, alice.boxSecretKey);
    const dmBuf = encodePacket({
      version: 1,
      type: MsgType.P2P_DM,
      priority: Priority.LOW,
      ttl: 4,
      packetId: 'fedcba9876543210',
      senderId: alice.senderId,
      targetId: bob.senderId,
      timestamp: 1796502000,
      lat: 52.21,
      lon: 21.01,
      subtype: 0,
      payloadText: cipher,
    });
    // raw bytes: 24 B nonce + 16 B MAC + plaintext, no Base64 overhead, no trailer
    expect(dmBuf.byteLength).toBe(HEADER_SIZE + 24 + 16 + new TextEncoder().encode('Jestem przy punkcie wody').length);
    const decodedDm = decodePacket(dmBuf);
    expect(decodedDm.targetId).toBe(bob.senderId);
    expect(decodedDm.authTagOrSig).toBe(undefined);
    expect(decryptP2PMessage(decodedDm.payloadText, alice.boxPublicKeyBase64, bob.boxSecretKey)).toBe('Jestem przy punkcie wody');
  });

  it('encodes ACK as the raw 8-byte Packet_ID', () => {
    const buf = encodePacket({
      version: 1,
      type: MsgType.ACK,
      priority: Priority.LOW,
      ttl: 5,
      packetId: '00000000000000aa',
      senderId: 'AEG-AABB-CCDD',
      targetId: 'AEG-1122-3344',
      timestamp: 1796502000,
      lat: 0,
      lon: 0,
      subtype: 0,
      payloadText: 'fedcba9876543210',
    });
    expect(buf.byteLength).toBe(HEADER_SIZE + 8);
    expect(decodePacket(buf).payloadText).toBe('fedcba9876543210');
  });

  it('demonstrates 80-85%+ bandwidth reduction compared to JSON', () => {
    const packet = {
      version: 1,
      type: MsgType.HAZARD_REPORT,
      priority: Priority.HIGH,
      ttl: 5,
      packetId: 'abcdef0123456789',
      senderId: 'AEG-7F9A-3C12',
      targetId: 'BROADCAST',
      timestamp: 1796500000,
      lat: 52.2297,
      lon: 21.0122,
      subtype: HazardCode.FIRE,
      payloadText: 'Pożar',
    };

    const binarySize = encodePacket(packet).byteLength;
    const jsonSize = estimateJsonSize(packet);
    const reduction = 1 - binarySize / jsonSize;

    expect(binarySize).toBeLessThanOrEqual(48);
    expect(reduction).toBeGreaterThan(0.8);
  });

  it('safely truncates notes exceeding the per-type limit without splitting UTF-8 chars', () => {
    const longText = 'żółć'.repeat(60); // 240 chars, > 64 bytes in UTF-8
    const buf = encodePacket({
      version: 1,
      type: MsgType.HAZARD_REPORT,
      priority: Priority.HIGH,
      ttl: 3,
      packetId: '1111222233334444',
      senderId: 'AEG-0001-0002',
      targetId: 'BROADCAST',
      timestamp: 1796500000,
      lat: 52.2,
      lon: 21.0,
      subtype: HazardCode.ROAD_BLOCKED,
      payloadText: longText,
    });

    const decoded = decodePacket(buf);
    expect(new TextEncoder().encode(decoded.payloadText).length).toBeLessThanOrEqual(MAX_PAYLOAD_LEN[MsgType.HAZARD_REPORT]);
    expect(decoded.payloadText).not.toContain('\uFFFD');
  });

  it('losslessly encodes and decodes CMD-XXXX-XXXX and GW-XXXX-XXXX IDs', () => {
    const buf = encodePacket({
      version: 1,
      type: MsgType.GLOBAL_ALERT,
      priority: Priority.CRITICAL,
      ttl: 5,
      packetId: computePacketId(COMMAND_CENTER_ID, 1796500000, 'ALERT'),
      senderId: COMMAND_CENTER_ID,
      targetId: 'GW-CAFE-BABE',
      timestamp: 1796500000,
      lat: 52.23,
      lon: 21.01,
      subtype: HazardCode.FLOOD,
      payloadText: 'ALERT',
    });

    const decoded = decodePacket(buf);
    expect(decoded.senderId).toBe(COMMAND_CENTER_ID);
    expect(decoded.targetId).toBe('GW-CAFE-BABE');
  });

  it('verifies Command Center frame signatures on decode (fail-closed on unsigned, tampered, spoofed; survives TTL decrement)', () => {
    const attackerKp = nacl.sign.keyPair();
    const basePacket = {
      version: 1,
      type: MsgType.GLOBAL_ALERT,
      priority: Priority.CRITICAL,
      ttl: 7,
      packetId: '0123456789abcdef',
      senderId: COMMAND_CENTER_ID,
      targetId: 'BROADCAST',
      timestamp: 1796501000,
      lat: 52.23,
      lon: 21.02,
      subtype: HazardCode.FLOOD,
      payloadText: 'EWAKUACJA: Zalanie ul. Czerniakowskiej',
    };

    const valid = encodeSignedPacket(basePacket);
    expect(decodePacket(valid).isVerifiedSignature).toBe(true);

    // a relay decrements TTL (rewrites byte 1 only) -> signature still valid
    expect(decodePacket(withTtl(valid, 2)).isVerifiedSignature).toBe(true);

    expect(decodePacket(encodePacket(basePacket)).isVerifiedSignature).toBe(false);
    expect(decodePacket(encodeSignedPacket(basePacket, attackerKp.secretKey)).isVerifiedSignature).toBe(false);

    // tampered payload
    const tamperedText = valid.slice();
    tamperedText[HEADER_SIZE] ^= 0x01;
    expect(decodePacket(tamperedText).isVerifiedSignature).toBe(false);

    // replay of a genuine alert at another location (lat bytes 26..29) is rejected too
    const moved = valid.slice();
    moved[29] ^= 0x10;
    expect(decodePacket(moved).isVerifiedSignature).toBe(false);

    // manual signFrame + encodePacket gives the same result as encodeSignedPacket
    const body = encodePacket(basePacket);
    expect(decodePacket(encodePacket(basePacket, signFrame(body))).isVerifiedSignature).toBe(true);
  });

  it('produces frames that the mesh router (Agent 2 validateFrame) accepts for every message type', () => {
    const alice = createIdentity();
    const bob = createIdentity();
    const common = { version: 1, ttl: 5, senderId: alice.senderId, targetId: 'BROADCAST', timestamp: 1796500000, lat: 52.2, lon: 21.0 };
    const frames = [
      encodeSignedPacket({ ...common, type: MsgType.GLOBAL_ALERT, priority: Priority.CRITICAL, packetId: '1000000000000001', subtype: 1, payloadText: 'Ż'.repeat(200) }),
      encodePacket({ ...common, type: MsgType.HAZARD_REPORT, priority: Priority.HIGH, packetId: '1000000000000002', subtype: 1, payloadText: 'Zalana piwnica, woda 40 cm, ul. Puławska 120. Potrzebna pomoc!!!' }),
      encodeSignedPacket({ ...common, type: MsgType.RESOURCE_UPDATE, priority: Priority.MEDIUM, packetId: '1000000000000003', subtype: 0x10, payloadText: 'W1:DEPLETED' }),
      encodePacket({ ...common, type: MsgType.RESOURCE_UPDATE, priority: Priority.MEDIUM, packetId: '1000000000000004', subtype: 0x10, payloadText: 'W1:LOW' }),
      encodePacket({ ...common, type: MsgType.P2P_DM, priority: Priority.LOW, packetId: '1000000000000005', subtype: 0, targetId: bob.senderId, payloadText: encryptP2PMessage('x'.repeat(MAX_P2P_PLAINTEXT_BYTES), bob.boxPublicKeyBase64, alice.boxSecretKey) }),
      encodePacket({ ...common, type: MsgType.ACK, priority: Priority.LOW, packetId: '1000000000000006', subtype: 0, payloadText: '1000000000000005' }),
    ];
    for (const f of frames) {
      const v = validateFrame(f);
      expect(v.ok ? 'ok' : v.reason).toBe('ok');
    }
  });

  it('throws RangeError when encrypted P2P_DM payload exceeds MAX_PAYLOAD_BYTES', () => {
    const tooLong = btoa('A'.repeat(MAX_PAYLOAD_BYTES + 1));
    expect(() =>
      encodePacket({
        version: 1,
        type: MsgType.P2P_DM,
        priority: Priority.LOW,
        ttl: 4,
        packetId: '1234567890abcdef',
        senderId: 'AEG-0001-0001',
        targetId: 'AEG-0002-0002',
        timestamp: 1796500000,
        lat: 52.2,
        lon: 21.0,
        subtype: 0,
        payloadText: tooLong,
      })
    ).toThrow(RangeError);
  });

  it('computes exact Semtech LoRa SF9 Time-on-Air (328.7 ms for 50B @ BW125, CR4/5, CRC)', () => {
    const airtime50 = estimateLoRaAirtimeMs(50, 9, 125000);
    const airtime36 = estimateLoRaAirtimeMs(36, 9, 125000);
    expect(airtime50).toBeCloseTo(328.7, 1);
    expect(airtime36).toBeLessThan(airtime50);
    expect(estimateLoRaAirtimeMs(50, 7, 125000)).toBeLessThan(airtime50);
  });
});
