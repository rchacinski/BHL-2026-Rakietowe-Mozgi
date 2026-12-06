// Cross-agent integration test (added during the merge):
// Agent 1 codec + signatures  →  Agent 2 router (real WebSocket)  →  decode + verify at another node.
// Also covers the router messages the Agent 4 shell relies on: INJECT_FROM, PACKET_DELIVERED.frameHex,
// PACKET_HOP.msgType, SET_SPREADING_FACTOR, RESET_AIRTIME.

import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { startMeshServer, type MeshServer } from '../index';
import { HazardCode, MsgType, Priority } from '../../src/shared/contracts';
import { decodePacket, encodePacket, encodeSignedPacket } from '../../src/protocol/packetCodec';
import { COMMAND_CENTER_ID } from '../warsawTopology';

const MY_PHONE = 'AEG-C0DE-5A11';

function hexToBytes(hex: string): Uint8Array {
  return Uint8Array.from(hex.match(/../g) ?? [], (h) => parseInt(h, 16));
}

async function connect(port: number, opts: { autoPong?: boolean } = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/mesh`, opts);
  const messages: any[] = [];
  ws.on('message', (data, isBinary) => {
    if (!isBinary) messages.push(JSON.parse(data.toString()));
  });
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
  return { ws, messages, json: (o: unknown) => ws.send(JSON.stringify(o)) };
}

async function waitFor<T>(fn: () => T | undefined, ms = 4000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 20));
  }
}

describe('Router protocol used by the shell (single-laptop demo)', () => {
  let server: MeshServer;
  after(async () => server?.close());

  it('INJECT_FROM a phone → signed alert from CC → every node can decode + verify via PACKET_DELIVERED.frameHex', async () => {
    server = await startMeshServer({ port: 0, simulatorOptions: { hopDelayMs: 20 }, topologyIntervalMs: 0, log: () => {} });
    const c = await connect(server.port);
    c.json({ type: 'REGISTER_NODE', role: 'COMMAND_CENTER', nodeId: COMMAND_CENTER_ID });
    await waitFor(() => c.messages.find((m) => m.type === 'REGISTERED'));

    // hazard report injected at the citizen's phone (not at the CC the socket is bound to)
    const report = encodePacket({
      version: 1, type: MsgType.HAZARD_REPORT, priority: Priority.HIGH, ttl: 5, packetId: '00000000000000a1',
      senderId: 'AEG-1234-ABCD', targetId: 'BROADCAST', timestamp: 1796500000, lat: 52.186, lon: 21.027,
      subtype: HazardCode.FLOOD, payloadText: 'Zalana piwnica',
    });
    c.json({ type: 'INJECT_FROM', nodeId: MY_PHONE });
    c.ws.send(report);
    const firstHop = await waitFor(() => c.messages.find((m) => m.type === 'PACKET_HOP' && m.event.packetId === '00000000000000a1'));
    assert.equal(firstHop.event.fromNodeId, MY_PHONE);
    assert.equal(firstHop.msgType, MsgType.HAZARD_REPORT);
    const atCC = await waitFor(() =>
      c.messages.find((m) => m.type === 'PACKET_DELIVERED' && m.event.nodeId === COMMAND_CENTER_ID && m.event.packetId === '00000000000000a1'),
    );
    const decoded = decodePacket(hexToBytes(atCC.event.frameHex));
    assert.equal(decoded.senderId, 'AEG-1234-ABCD');
    assert.equal(decoded.payloadText, 'Zalana piwnica');
    assert.ok(decoded.ttl < 5, 'TTL decremented by relays');

    // signed alert from the CC reaches my phone; signature still valid after TTL changes
    const alert = encodeSignedPacket({
      version: 1, type: MsgType.GLOBAL_ALERT, priority: Priority.CRITICAL, ttl: 5, packetId: '00000000000000a2',
      senderId: COMMAND_CENTER_ID, targetId: 'BROADCAST', timestamp: 1796500100, lat: 52.19, lon: 21.02,
      subtype: HazardCode.FLOOD, payloadText: 'EWAKUACJA: Zalanie Puławskiej.',
    });
    c.ws.send(alert);
    const atMe = await waitFor(() =>
      c.messages.find((m) => m.type === 'PACKET_DELIVERED' && m.event.nodeId === MY_PHONE && m.event.packetId === '00000000000000a2'),
    );
    const alertAtMe = decodePacket(hexToBytes(atMe.event.frameHex));
    assert.equal(alertAtMe.senderId, COMMAND_CENTER_ID, 'node id survives the 6-byte Sender_ID field');
    assert.equal(alertAtMe.isVerifiedSignature, true);
    c.ws.close();
  });

  it('SET_SPREADING_FACTOR and RESET_AIRTIME change the router state', async () => {
    const c = await connect(server.port);
    c.json({ type: 'SET_SPREADING_FACTOR', sf: 12 });
    await waitFor(() => (server.simulator.lora.spreadingFactor === 12 ? true : undefined));
    c.json({ type: 'SET_SPREADING_FACTOR', sf: 99 });
    await waitFor(() => c.messages.find((m) => m.type === 'ERROR'));
    c.json({ type: 'RESET_AIRTIME' });
    await waitFor(() => (server.simulator.snapshot().nodes.every((n) => n.airtimeUsedMs === 0) ? true : undefined));
    c.ws.close();
  });
  it('two phones with the app, each on its own node: a message from one reaches the other', async () => {
    const srv = await startMeshServer({ port: 0, simulatorOptions: { hopDelayMs: 20 }, topologyIntervalMs: 0, log: () => {} });
    try {
      const a = await connect(srv.port);
      const b = await connect(srv.port);
      // Oba telefony w tym samym miejscu (np. sala hackathonu), dom gdzie indziej.
      const here = { lat: 52.2297, lon: 21.0122 };
      a.json({ type: 'REGISTER_NODE', role: 'CITIZEN_PHONE', nodeId: 'AEG-AAAA-0001', label: 'A', ...here });
      b.json({ type: 'REGISTER_NODE', role: 'CITIZEN_PHONE', nodeId: 'AEG-BBBB-0002', label: 'B', lat: here.lat + 0.0003, lon: here.lon });
      const regA = await waitFor(() => a.messages.find((m) => m.type === 'REGISTERED'));
      const regB = await waitFor(() => b.messages.find((m) => m.type === 'REGISTERED'));
      assert.equal(regA.nodeId, 'AEG-AAAA-0001', 'phone keeps its own identity as node id');
      assert.equal(regB.nodeId, 'AEG-BBBB-0002');
      const home = (lat: number) => [{ kind: 'home', label: 'Dom', lat, lon: 21.0 }];
      a.json({ type: 'REGISTER_USER', userId: 'AEG-AAAA-0001', nodeId: 'AEG-AAAA-0001', places: home(52.16) });
      b.json({ type: 'REGISTER_USER', userId: 'AEG-BBBB-0002', nodeId: 'AEG-BBBB-0002', places: home(52.29) });

      const dm = encodePacket({
        version: 1, type: MsgType.P2P_DM, priority: Priority.LOW, ttl: 15, packetId: '00000000000000d1',
        senderId: 'AEG-AAAA-0001', targetId: 'AEG-BBBB-0002', timestamp: 1796500000, lat: here.lat, lon: here.lon,
        subtype: 0, payloadText: 'x'.repeat(60),
      });
      await new Promise((r) => setTimeout(r, 50));
      a.ws.send(dm);
      const atB = await waitFor(() =>
        b.messages.find((m) => m.type === 'PACKET_DELIVERED' && m.event.nodeId === 'AEG-BBBB-0002' && m.event.packetId === '00000000000000d1'),
      );
      assert.ok(atB);
      a.ws.close();
      b.ws.close();
    } finally {
      await srv.close();
    }
  });
  it('a sleeping phone (no answer to ping) goes offline; missed messages are replayed when it comes back', async () => {
    const srv = await startMeshServer({ port: 0, simulatorOptions: { hopDelayMs: 20 }, topologyIntervalMs: 0, heartbeatMs: 100, log: () => {} });
    try {
      const here = { lat: 52.2297, lon: 21.0122 };
      // Telefon B „zasypia”: połączenie wisi, ale nie odpowiada na ping.
      const b = await connect(srv.port, { autoPong: false });
      b.json({ type: 'REGISTER_NODE', role: 'CITIZEN_PHONE', nodeId: 'AEG-BBBB-0003', label: 'B', ...here });
      await waitFor(() => b.messages.find((m) => m.type === 'REGISTERED'));
      b.json({ type: 'REGISTER_USER', userId: 'AEG-BBBB-0003', nodeId: 'AEG-BBBB-0003', places: [{ kind: 'home', label: 'Dom', ...here }] });
      await waitFor(() => (srv.simulator.getNode('AEG-BBBB-0003')?.online === false ? true : undefined), 2000);

      // A wysyła wiadomość, gdy B śpi.
      const a = await connect(srv.port);
      a.json({ type: 'REGISTER_NODE', role: 'CITIZEN_PHONE', nodeId: 'AEG-AAAA-0003', label: 'A', lat: here.lat, lon: here.lon + 0.002 });
      await waitFor(() => a.messages.find((m) => m.type === 'REGISTERED'));
      a.ws.send(
        encodePacket({
          version: 1, type: MsgType.P2P_DM, priority: Priority.LOW, ttl: 15, packetId: '00000000000000d3',
          senderId: 'AEG-AAAA-0003', targetId: 'AEG-BBBB-0003', timestamp: 1796500000, lat: here.lat, lon: here.lon,
          subtype: 0, payloadText: 'y'.repeat(60),
        }),
      );
      await new Promise((r) => setTimeout(r, 300));

      // B budzi się (nowe połączenie) → dostaje wiadomość.
      const b2 = await connect(srv.port);
      b2.json({ type: 'REGISTER_NODE', role: 'CITIZEN_PHONE', nodeId: 'AEG-BBBB-0003', label: 'B', ...here });
      const got = await waitFor(() =>
        b2.messages.find((m) => m.type === 'PACKET_DELIVERED' && m.event.nodeId === 'AEG-BBBB-0003' && m.event.packetId === '00000000000000d3'),
      );
      assert.ok(got);
      a.ws.close();
      b2.ws.close();
    } finally {
      await srv.close();
    }
  });
});
