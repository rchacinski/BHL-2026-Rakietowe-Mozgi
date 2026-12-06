import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { MsgType, Priority } from '../../shared/contracts';
import { parseFrameHeader } from '../frameHeader';
import { MeshClient, memoryQueueStorage } from '../meshClient';
import type { TopologySnapshot } from '../meshProtocol';
import { startMeshServer, type MeshServer } from '../../../server/index';
import { makeFrame, packetIdOf } from '../../../server/__tests__/helpers';

const quiet = () => {};

async function waitFor(pred: () => boolean, timeoutMs = 3000, label = 'condition'): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

function client(url: string, role: 'CITIZEN_PHONE' | 'COMMAND_CENTER' | 'OBSERVER', nodeId?: string) {
  return new MeshClient({ url, role, nodeId, label: `test-${role}`, queueStorage: memoryQueueStorage(), reconnectMinDelayMs: 30, reconnectMaxDelayMs: 200 });
}

function collectFrames(c: MeshClient): string[] {
  const ids: string[] = [];
  c.on('frame', (f) => ids.push(parseFrameHeader(f).packetId));
  return ids;
}

describe('MeshClient ↔ Mesh Router (real WebSocket)', () => {
  const servers: MeshServer[] = [];
  const clients: MeshClient[] = [];
  after(async () => {
    for (const c of clients) c.disconnect();
    for (const s of servers) await s.close().catch(() => undefined);
  });

  const start = async (port = 0) => {
    const srv = await startMeshServer({ port, host: '127.0.0.1', simulatorOptions: { hopDelayMs: 20 }, topologyIntervalMs: 0, log: quiet });
    servers.push(srv);
    return srv;
  };

  it('queues frames while offline and flushes them CRITICAL → HIGH → LOW on connect', async () => {
    const srv = await start();
    const url = `ws://127.0.0.1:${srv.port}/mesh`;
    const cc = client(url, 'COMMAND_CENTER');
    const phone = client(url, 'CITIZEN_PHONE');
    clients.push(cc, phone);
    const atCC = collectFrames(cc);
    const sent: string[] = [];
    phone.on('sent', (id) => sent.push(id));

    assert.equal(phone.send(makeFrame({ id: 1, type: MsgType.P2P_DM, priority: Priority.LOW })), 'QUEUED');
    assert.equal(phone.send(makeFrame({ id: 2, type: MsgType.HAZARD_REPORT, priority: Priority.HIGH })), 'QUEUED');
    assert.equal(phone.send(makeFrame({ id: 3, type: MsgType.GLOBAL_ALERT, priority: Priority.CRITICAL, payloadLen: 30 })), 'QUEUED');
    assert.equal(phone.queueLength, 3);
    assert.deepEqual(phone.getQueuedFrames().map((q) => q.priority), [0, 1, 3]);

    cc.connect();
    phone.connect();
    await waitFor(() => atCC.length === 3, 3000, 'CC to receive 3 frames');
    assert.deepEqual(sent, [packetIdOf(3), packetIdOf(2), packetIdOf(1)]);
    assert.equal(phone.queueLength, 0);
    assert.equal(phone.status, 'ONLINE');
    assert.match(phone.nodeId!, /^PH-/);
    assert.equal(cc.nodeId, 'CC-WAW');

    // Once online and the queue is empty, frames go out immediately.
    assert.equal(phone.send(makeFrame({ id: 4 })), 'SENT');
    await waitFor(() => atCC.includes(packetIdOf(4)));
  });

  it('kill switch from an observer reroutes traffic; hop events stream to clients', async () => {
    const srv = await start();
    const url = `ws://127.0.0.1:${srv.port}/mesh`;
    const cc = client(url, 'COMMAND_CENTER');
    const phone = client(url, 'CITIZEN_PHONE');
    const observer = client(url, 'OBSERVER');
    clients.push(cc, phone, observer);
    const atCC = collectFrames(cc);
    let topo: TopologySnapshot | null = null;
    const hops: { from: string; to: string }[] = [];
    observer.on('topology', (t) => (topo = t));
    observer.on('hop', (h) => hops.push({ from: h.fromNodeId, to: h.toNodeId }));
    [cc, phone, observer].forEach((c) => c.connect());
    await waitFor(() => cc.status === 'ONLINE' && phone.status === 'ONLINE' && observer.status === 'ONLINE');

    // Wszystkie bramy w zasięgu telefonu (Wierzbno) padają → do sieci tylko przez Bluetooth.
    const dead = ['GW-MOK', 'GW-MO2', 'GW-WI2'];
    for (const g of dead) observer.toggleNodeStatus(g, false);
    await waitFor(() => dead.every((g) => topo?.nodes.find((n) => n.id === g)?.online === false), 3000, 'topology update');

    phone.send(makeFrame({ id: 10 }));
    await waitFor(() => atCC.includes(packetIdOf(10)), 3000, 'rerouted delivery');
    assert.ok(hops.some((h) => h.from === phone.nodeId && h.to.startsWith('AEG-')), 'first hop over Bluetooth to a neighbour phone');
    assert.ok(!hops.some((h) => dead.includes(h.to)));
  });

  it('survives a router restart: auto-reconnects, keeps its node id and flushes the offline queue', async () => {
    const first = await start();
    const port = first.port;
    const url = `ws://127.0.0.1:${port}/mesh`;
    const cc = client(url, 'COMMAND_CENTER');
    const phone = client(url, 'CITIZEN_PHONE');
    clients.push(cc, phone);
    const atCC = collectFrames(cc);
    cc.connect();
    phone.connect();
    await waitFor(() => phone.status === 'ONLINE' && cc.status === 'ONLINE');
    const nodeId = phone.nodeId;

    await first.close();
    await waitFor(() => phone.status === 'OFFLINE', 3000, 'phone to notice outage');
    assert.equal(phone.send(makeFrame({ id: 20 })), 'QUEUED');

    await start(port);
    await waitFor(() => atCC.includes(packetIdOf(20)), 5000, 'delivery after restart');
    assert.equal(phone.nodeId, nodeId);
    assert.equal(phone.queueLength, 0);
  });

  it('rejects malformed frames locally', () => {
    const phone = client('ws://127.0.0.1:1/mesh', 'CITIZEN_PHONE');
    assert.throws(() => phone.send(new Uint8Array(5)), /Invalid OmniNode frame/);
  });
});
