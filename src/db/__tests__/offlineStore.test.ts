import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { expect } from '../../test/expect';
import {
  OmniNodeOfflineDatabase,
  enqueueOutboundPacket,
  getActiveGlobalAlerts,
  getActiveResources,
  getContacts,
  getMessagesForPeer,
  getPendingOutboundPackets,
  getVerifiedReports,
  saveIncomingPacket,
  seedInitialWarsawData,
  updateReportStatus,
} from '../offlineStore';
import { HazardCode, MsgType, Priority } from '../../shared/contracts';
import { decodePacket, encodePacket, encodeSignedPacket } from '../../protocol/packetCodec';
import { createIdentity, encryptP2PMessage } from '../../protocol/crypto';

describe('offlineStore (Dexie IndexedDB)', () => {
  let testDb: OmniNodeOfflineDatabase;

  beforeEach(() => {
    testDb = new OmniNodeOfflineDatabase(`test-omninode-${Date.now()}-${Math.random()}`);
  });

  afterEach(async () => {
    await testDb.delete();
  });

  it('seeds 8 Warsaw emergency resources and 2 demo contacts on first boot', async () => {
    await seedInitialWarsawData(testDb);
    // Calling a second time should remain idempotent
    await seedInitialWarsawData(testDb);

    const resources = await getActiveResources(true, testDb);
    const contacts = await getContacts(testDb);

    expect(resources).toHaveLength(8);
    expect(contacts).toHaveLength(2);
    expect(resources.some((r) => r.name.includes('Politechnika Warszawska'))).toBe(true);
    expect(resources.some((r) => r.name.includes('Szpital Banacha'))).toBe(true);
    // same IDs as the Command Center (command/resources.ts)
    expect(resources.map((r) => r.id).sort()).toEqual(['G1', 'G2', 'M1', 'S1', 'S2', 'W1', 'W2', 'W3']);
  });

  it('applies only Command-Center-signed RESOURCE_UPDATE packets ("W1:DEPLETED")', async () => {
    await seedInitialWarsawData(testDb);
    const base = {
      version: 1,
      type: MsgType.RESOURCE_UPDATE,
      priority: Priority.MEDIUM,
      ttl: 5,
      senderId: 'CC-WAW',
      targetId: 'BROADCAST',
      timestamp: 1796500000,
      lat: 52.2206,
      lon: 21.0101,
      subtype: 0x10,
      payloadText: 'W1:DEPLETED',
    };
    // unsigned (spoofed by anyone on the mesh) -> ignored
    expect(await saveIncomingPacket(decodePacket(encodePacket({ ...base, packetId: '0000000000000001' })), testDb)).toBe(false);
    expect((await testDb.resources.get('W1'))?.status).toBe('ACTIVE');
    // signed -> applied
    expect(await saveIncomingPacket(decodePacket(encodeSignedPacket({ ...base, packetId: '0000000000000002' })), testDb)).toBe(true);
    expect((await testDb.resources.get('W1'))?.status).toBe('DEPLETED');
  });

  it('keeps the newest Command Center decision when resource updates arrive out of order', async () => {
    await seedInitialWarsawData(testDb);
    const update = (packetId: string, timestamp: number, status: string) =>
      decodePacket(
        encodeSignedPacket({
          version: 1,
          type: MsgType.RESOURCE_UPDATE,
          priority: Priority.MEDIUM,
          ttl: 5,
          packetId,
          senderId: 'CC-WAW',
          targetId: 'BROADCAST',
          timestamp,
          lat: 52.2206,
          lon: 21.0101,
          subtype: 0x10,
          payloadText: `W1:${status}`,
        }),
      );
    // 12:10 "wyczerpany" arrives first; the older 12:00 "aktywny" was held in a gateway and comes later
    expect(await saveIncomingPacket(update('00000000000000a2', 1796500600, 'DEPLETED'), testDb)).toBe(true);
    expect(await saveIncomingPacket(update('00000000000000a1', 1796500000, 'ACTIVE'), testDb)).toBe(true);
    expect((await testDb.resources.get('W1'))?.status).toBe('DEPLETED');
    // a newer decision still wins
    await saveIncomingPacket(update('00000000000000a3', 1796501200, 'LOW'), testDb);
    expect((await testDb.resources.get('W1'))?.status).toBe('LOW');
  });

  it('a forged alert does not burn the Packet_ID of the genuine one', async () => {
    const alert = {
      version: 1,
      type: MsgType.GLOBAL_ALERT,
      priority: Priority.CRITICAL,
      ttl: 5,
      packetId: 'abcabcabcabcabc0',
      senderId: 'CC-WAW',
      targetId: 'BROADCAST',
      timestamp: 1796500000,
      lat: 52.23,
      lon: 21.01,
      subtype: HazardCode.FLOOD,
      payloadText: 'EWAKUACJA',
      rawByteLength: 0,
    };
    expect(await saveIncomingPacket({ ...alert, payloadText: 'FAŁSZYWY', isVerifiedSignature: false }, testDb)).toBe(false);
    expect(await saveIncomingPacket({ ...alert, isVerifiedSignature: true }, testDb)).toBe(true);
  });

  it('deduplicates incoming packets and stores reports & messages', async () => {
    const reportPacket = {
      version: 1,
      type: MsgType.HAZARD_REPORT,
      priority: Priority.HIGH,
      ttl: 5,
      packetId: 'aaaa1111bbbb2222',
      senderId: 'AEG-1234-5678',
      targetId: 'BROADCAST',
      timestamp: 1796500000,
      lat: 52.22,
      lon: 21.01,
      subtype: HazardCode.POWER_OUTAGE,
      payloadText: 'Brak prądu na Mokotowie',
      rawByteLength: 59,
    };

    const first = await saveIncomingPacket(reportPacket, testDb);
    const duplicate = await saveIncomingPacket(reportPacket, testDb);

    expect(first).toBe(true);
    expect(duplicate).toBe(false);

    await updateReportStatus(reportPacket.packetId, 'VERIFIED', 3, testDb);
    const verified = await getVerifiedReports(testDb);
    expect(verified).toHaveLength(1);
    expect(verified[0].description).toBe('Brak prądu na Mokotowie');
  });

  it('orders outbound queue by strict QoS priority and updates status on ACK', async () => {
    const me = createIdentity();
    const peer = createIdentity();
    const lowPkt = {
      version: 1,
      type: MsgType.P2P_DM,
      priority: Priority.LOW,
      ttl: 4,
      packetId: '1111000011110000',
      senderId: me.senderId,
      targetId: peer.senderId,
      timestamp: 1796500100,
      lat: 52.22,
      lon: 21.01,
      subtype: 0,
      payloadText: encryptP2PMessage('Cześć', peer.boxPublicKeyBase64, me.boxSecretKey),
    };
    const critPkt = {
      version: 1,
      type: MsgType.GLOBAL_ALERT,
      priority: Priority.CRITICAL,
      ttl: 7,
      packetId: '9999000099990000',
      senderId: 'CMD-01',
      targetId: 'BROADCAST',
      timestamp: 1796500200,
      lat: 52.23,
      lon: 21.02,
      subtype: HazardCode.FLOOD,
      payloadText: 'EWAKUACJA',
      isVerifiedSignature: true,
    };

    await enqueueOutboundPacket(lowPkt, encodePacket(lowPkt), testDb);
    await enqueueOutboundPacket(critPkt, encodeSignedPacket(critPkt), testDb);

    const queue = await getPendingOutboundPackets(testDb);
    expect(queue.map((q) => q.packetId)).toEqual([critPkt.packetId, lowPkt.packetId]);

    // Simulate ACK arriving for the P2P DM
    await saveIncomingPacket(
      {
        version: 1,
        type: MsgType.ACK,
        priority: Priority.MEDIUM,
        ttl: 4,
        packetId: 'ac00000111122223',
        senderId: peer.senderId,
        targetId: me.senderId,
        timestamp: 1796500300,
        lat: 0,
        lon: 0,
        subtype: 0,
        payloadText: lowPkt.packetId,
        rawByteLength: 52,
      },
      testDb
    );

    const msgs = await getMessagesForPeer(peer.senderId, testDb);
    expect(msgs).toHaveLength(1);
    expect(msgs[0].status).toBe('DELIVERED');
  });

  it('rejects unsigned or forged GLOBAL_ALERT packets (fail-closed) and returns verified alerts newest-first', async () => {
    const unsignedAlert = {
      version: 1,
      type: MsgType.GLOBAL_ALERT,
      priority: Priority.CRITICAL,
      ttl: 5,
      packetId: 'alert-unsigned-01',
      senderId: 'CMD-0001-0001',
      targetId: 'BROADCAST',
      timestamp: 1796500100,
      lat: 52.23,
      lon: 21.01,
      subtype: HazardCode.FLOOD,
      payloadText: 'FAKE UNSIGNED ALERT',
      rawByteLength: 60,
    };

    const forgedAlert = {
      ...unsignedAlert,
      packetId: 'alert-forged-0002',
      payloadText: 'FORGED ALERT',
      isVerifiedSignature: false,
    };

    const validAlertOlder = {
      ...unsignedAlert,
      packetId: 'alert-valid-00003',
      timestamp: 1796500200,
      payloadText: 'ALERT 1',
      isVerifiedSignature: true,
    };

    const validAlertNewer = {
      ...unsignedAlert,
      packetId: 'alert-valid-00004',
      timestamp: 1796500500,
      payloadText: 'ALERT 2',
      isVerifiedSignature: true,
    };

    expect(await saveIncomingPacket(unsignedAlert, testDb)).toBe(false);
    expect(await saveIncomingPacket(forgedAlert, testDb)).toBe(false);
    expect(await saveIncomingPacket(validAlertOlder, testDb)).toBe(true);
    expect(await saveIncomingPacket(validAlertNewer, testDb)).toBe(true);

    const activeAlerts = await getActiveGlobalAlerts(testDb);
    expect(activeAlerts).toHaveLength(2);
    expect(activeAlerts.map((a) => a.payloadText)).toEqual(['ALERT 2', 'ALERT 1']);
  });
});
