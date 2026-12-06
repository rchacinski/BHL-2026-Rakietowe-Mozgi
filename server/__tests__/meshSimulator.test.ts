import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { MsgType, Priority } from '../../src/shared/contracts';
import { parseFrameHeader } from '../../src/network/frameHeader';
import { encodeNodeId } from '../../src/protocol/packetCodec';
import { MeshSimulator, type SimEvent } from '../meshSimulator';
import { loraAirtimeMs } from '../airtime';
import { haversineKm } from '../geo';
import { DEMO_NODES } from '../../src/components/visualizer/demoTopology';
import { COMMAND_CENTER_ID, DEFAULT_PHONE_POSITION } from '../warsawTopology';
import { ManualClock, makeFrame, packetIdOf } from './helpers';

const HOP = 250;
const USER = 'PH-USER';
// Unified topology (src/components/visualizer/demoTopology.ts, regular grid): USER appears in Wierzbno,
// where the only gateway in range is GW-MOK; the BLE lattice runs north along Puławska to GW-SRD.
const GW_MOK = 'GW-MOK';
const GW_SRD = 'GW-SRD';
const BLE_BRIDGE = 'AEG-4E8F-0B93'; // Dolny Mokotów — next grid phone north of USER
const URSYNOW_PHONE = 'AEG-7F9A-3C12';

/** Gateways within LoRa range of USER. */
const gatewaysInRange = (sim: MeshSimulator) =>
  sim
    .neighborsOf(USER)
    .filter((n) => n.linkType === 'LORA_868MHZ')
    .map((n) => n.id);

/** Phones within BLE range of USER (all must die to isolate it). */
const bleNeighbours = (sim: MeshSimulator) =>
  sim
    .neighborsOf(USER)
    .filter((n) => n.linkType === 'BLE_P2P')
    .map((n) => n.id);

function setup(extra: ConstructorParameters<typeof MeshSimulator>[0] = {}) {
  const clock = new ManualClock();
  const sim = new MeshSimulator({ clock, hopDelayMs: HOP, ...extra });
  sim.addNode({ id: USER, label: 'User', type: 'CITIZEN_PHONE', lat: DEFAULT_PHONE_POSITION.lat, lon: DEFAULT_PHONE_POSITION.lon });
  const events: SimEvent[] = [];
  const delivered: { nodeId: string; ttl: number; packetId: string }[] = [];
  sim.onEvent((e) => events.push(e));
  sim.onDeliver((nodeId, frame) => {
    const h = parseFrameHeader(frame);
    delivered.push({ nodeId, ttl: h.ttl, packetId: h.packetId });
  });
  const hops = () => events.flatMap((e) => (e.type === 'PACKET_HOP' ? [e.event] : []));
  const drops = () => events.flatMap((e) => (e.type === 'PACKET_DROPPED' ? [e.event] : []));
  const atCC = () => delivered.filter((d) => d.nodeId === COMMAND_CENTER_ID);
  return { clock, sim, events, delivered, hops, drops, atCC };
}

describe('MeshSimulator — Warsaw demo topology', () => {
  it('seeds a regular hex lattice of gateways and randomly scattered, non-overlapping phones', () => {
    const { sim } = setup();
    const nodes = sim.snapshot().nodes;
    const gateways = nodes.filter((n) => n.type === 'LORA_GATEWAY');
    assert.ok(gateways.length >= 18, `${gateways.length} gateways`);
    assert.ok(nodes.filter((n) => n.type === 'CITIZEN_PHONE').length >= 140);
    for (const g of gateways) {
      // Hex lattice (3.5 km): only the first ring is within the 4.5 km LoRa backbone range.
      const gw = sim.neighborsOf(g.id).filter((x) => x.id.startsWith('GW-') || x.id === COMMAND_CENTER_ID);
      assert.ok(gw.length >= 2 && gw.length <= 6, `${g.id} has ${gw.length} backbone links`);
    }
    const phones = nodes.filter((n) => n.type === 'CITIZEN_PHONE' && n.id !== USER);
    const km = (a: { lat: number; lon: number }, b: { lat: number; lon: number }) => haversineKm(a.lat, a.lon, b.lat, b.lon);
    for (const p of phones) {
      for (const q of phones) if (p !== q) assert.ok(km(p, q) >= 0.74, `${p.id} overlaps ${q.id}`);
      for (const g of nodes.filter((n) => n.type !== 'CITIZEN_PHONE')) assert.ok(km(p, g) >= 0.69, `${p.id} overlaps ${g.id}`);
    }
    const ids = sim.neighborsOf(USER).map((x) => x.id);
    assert.ok(ids.includes(GW_MOK));
    assert.ok(ids.includes(BLE_BRIDGE));
    assert.equal(sim.neighborsOf(USER).find((n) => n.id === BLE_BRIDGE)!.linkType, 'BLE_P2P');
    assert.equal(sim.neighborsOf(USER).find((n) => n.id === GW_MOK)!.linkType, 'LORA_868MHZ');
  });
});

describe('MeshSimulator — routing', () => {
  let t: ReturnType<typeof setup>;
  beforeEach(() => {
    t = setup();
  });

  it('routes a hazard report along one path to the command center, decrementing TTL per hop', () => {
    const res = t.sim.inject(USER, makeFrame({ id: 1, ttl: 5 }));
    assert.deepEqual(res, { ok: true, packetId: packetIdOf(1) });
    t.clock.advance(10 * HOP);
    const cc = t.atCC();
    assert.equal(cc.length, 1, 'CC receives the packet once');
    const hops = t.hops();
    assert.equal(cc[0].ttl, 5 - hops.length, 'TTL drops by one per hop');
    assert.equal(`${hops[0].fromNodeId}>${hops[0].toNodeId}`, `${USER}>${GW_MOK}`, 'nearest gateway first');
    assert.ok(hops.every((h) => h.linkType === 'LORA_868MHZ'));
    assert.equal(hops[hops.length - 1].toNodeId, COMMAND_CENTER_ID);
    assert.ok(hops.some((h) => h.toNodeId === GW_SRD));
    assert.equal(new Set(hops.map((h) => h.fromNodeId)).size, hops.length, 'unicast: one transmission per hop');
    assert.equal(hops[0].ttlRemaining, 4);
    assert.ok(!t.drops().some((d) => d.reason === 'DUPLICATE'), 'no flooding → no duplicates');
  });

  it('gateways around USER down: Bluetooth only up to the next working gateway, then LoRa', () => {
    const dead = gatewaysInRange(t.sim);
    for (const g of dead) t.sim.setNodeOnline(g, false);
    t.sim.inject(USER, makeFrame({ id: 2, ttl: 15 }));
    t.clock.advance(12 * HOP);
    assert.equal(t.atCC().length, 1);
    const hops = t.hops();
    assert.ok(hops.every((h) => !dead.includes(h.toNodeId) && !dead.includes(h.fromNodeId)));
    assert.equal(hops[0].fromNodeId, USER);
    assert.equal(hops[0].linkType, 'BLE_P2P');
    const firstLora = hops.findIndex((h) => h.linkType === 'LORA_868MHZ');
    assert.ok(firstLora > 0);
    assert.ok(hops.slice(firstLora).every((h) => h.linkType === 'LORA_868MHZ'), 'once on the backbone it stays on LoRa');
    assert.equal(new Set(hops.map((h) => h.fromNodeId)).size, hops.length, 'each node transmits once');
  });

  it('all gateways down: Ursynów is more than TTL 5 phone hops away — the CC never gets it', () => {
    for (const g of t.sim.snapshot().nodes.filter((n) => n.type === 'LORA_GATEWAY')) t.sim.setNodeOnline(g.id, false);
    t.sim.inject(URSYNOW_PHONE, makeFrame({ id: 12, ttl: 5 }));
    t.clock.advance(20 * HOP);
    assert.equal(t.atCC().length, 0);
    assert.ok(t.drops().some((d) => d.reason === 'TTL_EXHAUSTED'));
  });

  it('Store-and-Forward: an isolated phone holds the packet and delivers it when a path appears', () => {
    for (const g of gatewaysInRange(t.sim)) t.sim.setNodeOnline(g, false);
    for (const p of bleNeighbours(t.sim)) t.sim.setNodeOnline(p, false);
    assert.equal(t.sim.neighborsOf(USER).length, 0);
    t.sim.inject(USER, makeFrame({ id: 3 }));
    t.clock.advance(10 * HOP);
    assert.ok(t.events.some((e) => e.type === 'PACKET_STORED' && e.event.nodeId === USER));
    assert.equal(t.atCC().length, 0);

    t.sim.setNodeOnline(GW_MOK, true); // the gateway gets power back
    t.clock.advance(12 * HOP);
    assert.equal(t.atCC().length, 1, 'held packet is flushed after the topology change');
  });

  it('Store-and-Forward also works for a moving phone', () => {
    t.sim.setNodeOnline(GW_MOK, false);
    for (const p of bleNeighbours(t.sim)) t.sim.setNodeOnline(p, false);
    t.sim.inject(USER, makeFrame({ id: 4 }));
    t.clock.advance(5 * HOP);
    t.sim.moveNode(USER, 52.215, 21.015); // within 3 km of GW-SRD
    t.clock.advance(10 * HOP);
    assert.equal(t.atCC().length, 1);
  });

  it('TTL: a broadcast frame sent with TTL 1 reaches only direct neighbours', () => {
    t.sim.inject(USER, makeFrame({ id: 5, ttl: 1, type: MsgType.RESOURCE_UPDATE }));
    t.clock.advance(10 * HOP);
    const reached = new Set(t.delivered.map((d) => d.nodeId));
    assert.deepEqual([...reached].sort(), t.sim.neighborsOf(USER).map((n) => n.id).sort());
    assert.ok(t.drops().some((d) => d.reason === 'TTL_EXHAUSTED'));
    assert.equal(t.atCC().length, 0);
  });

  it('rejects malformed, duplicate and TTL-0 frames on inject', () => {
    assert.equal((t.sim.inject(USER, new Uint8Array(10)) as any).reason, 'MALFORMED');
    const bad = makeFrame({ id: 6 });
    assert.equal((t.sim.inject(USER, bad.subarray(0, bad.length - 1)) as any).reason, 'MALFORMED');
    assert.equal(t.sim.inject(USER, makeFrame({ id: 7 })).ok, true);
    assert.equal((t.sim.inject(USER, makeFrame({ id: 7 })) as any).reason, 'DUPLICATE');
    assert.equal((t.sim.inject(USER, makeFrame({ id: 8, ttl: 0 })) as any).reason, 'TTL_EXHAUSTED');
    assert.equal((t.sim.inject('NOPE', makeFrame({ id: 9 })) as any).reason, 'UNKNOWN_NODE');
  });

  it('a node killed while a packet is in flight drops it (NODE_OFFLINE)', () => {
    t.sim.inject(USER, makeFrame({ id: 10 }));
    t.sim.setNodeOnline(GW_MOK, false); // dies before the 250 ms hop lands
    t.clock.advance(12 * HOP);
    assert.ok(t.drops().some((d) => d.nodeId === GW_MOK && d.reason === 'NODE_OFFLINE'));
    assert.equal(t.atCC().length, 1, 'still delivered via the BLE bridge');
  });

  it('only relays rewrite byte 1; every other byte arrives unchanged', () => {
    const original = makeFrame({ id: 11, ttl: 5 });
    let received: Uint8Array | null = null;
    t.sim.onDeliver((nodeId, frame) => {
      if (nodeId === COMMAND_CENTER_ID) received = frame;
    });
    t.sim.inject(USER, original);
    t.clock.advance(10 * HOP);
    assert.ok(received);
    const r = received as Uint8Array;
    assert.equal(r.length, original.length);
    for (let i = 0; i < r.length; i++) if (i !== 1) assert.equal(r[i], original[i], `byte ${i}`);
    assert.equal(r[1] & 0x03, Priority.HIGH);
  });
});

describe('MeshSimulator — private messages routed by the recipient’s places', () => {
  const FRIEND = 'AEG-1111-2222';
  const dm = (id: number) => {
    const f = makeFrame({ id, type: MsgType.P2P_DM, priority: Priority.LOW, ttl: 15 });
    f.set(encodeNodeId(FRIEND), 16);
    return f;
  };
  const URS = DEMO_NODES.find((n) => n.id === URSYNOW_PHONE)!;
  const ursynow = { kind: 'home' as const, label: 'Dom', lat: URS.lat, lon: URS.lon };

  it('goes over LoRa to the gateway nearest the recipient’s place and delivers locally', () => {
    const t = setup();
    t.sim.registerUser(FRIEND, URSYNOW_PHONE, [ursynow]);
    t.sim.inject(USER, dm(50));
    t.clock.advance(20 * HOP);
    assert.ok(t.delivered.some((d) => d.nodeId === URSYNOW_PHONE && d.packetId === packetIdOf(50)));
    const hops = t.hops();
    assert.equal(new Set(hops.map((h) => h.fromNodeId)).size, hops.length, 'unicast: each node transmits once');
    assert.ok(hops.length <= 8);
    assert.ok(t.events.some((e) => e.type === 'ROUTE_INFO' && e.place?.kind === 'home'));
  });

  it('recipient not around: waits in the gateway and is delivered when they come back', () => {
    const t = setup();
    t.sim.registerUser(FRIEND, URSYNOW_PHONE, [ursynow]);
    t.sim.setNodeOnline(URSYNOW_PHONE, false);
    t.sim.inject(USER, dm(51));
    t.clock.advance(20 * HOP);
    const waiting = t.events.find((e) => e.type === 'ROUTE_INFO' && e.waitingAt);
    assert.ok(waiting && waiting.type === 'ROUTE_INFO');
    assert.ok(waiting.waitingAt!.startsWith('GW-'), 'held by a LoRa gateway');
    assert.ok(!t.delivered.some((d) => d.nodeId === URSYNOW_PHONE));

    t.sim.setNodeOnline(URSYNOW_PHONE, true);
    t.clock.advance(10 * HOP);
    assert.ok(t.delivered.some((d) => d.nodeId === URSYNOW_PHONE && d.packetId === packetIdOf(51)));
  });
});

describe('MeshSimulator — QoS and duty cycle', () => {
  it('PRIO_0 preempts lower-priority frames waiting in the same queue', () => {
    const t = setup();
    t.sim.inject(USER, makeFrame({ id: 20, priority: Priority.LOW, type: MsgType.P2P_DM })); // goes out immediately
    t.sim.inject(USER, makeFrame({ id: 21, priority: Priority.LOW, type: MsgType.P2P_DM }));
    t.sim.inject(USER, makeFrame({ id: 22, priority: Priority.MEDIUM, type: MsgType.RESOURCE_UPDATE }));
    t.sim.inject(USER, makeFrame({ id: 23, priority: Priority.CRITICAL, type: MsgType.GLOBAL_ALERT, payloadLen: 40 }));
    t.clock.advance(10 * HOP);
    const order = [...new Set(t.hops().filter((h) => h.fromNodeId === USER).map((h) => h.packetId))];
    assert.deepEqual(order, [packetIdOf(20), packetIdOf(23), packetIdOf(22), packetIdOf(21)]);
  });

  it('LoRa airtime is accounted per transmission but never limits sending (no per-node cap)', () => {
    const airtime = loraAirtimeMs(makeFrame({ id: 0 }).length);
    const t = setup({ dutyCycle: { standardBudgetMs: airtime * 2.5 } });
    for (let i = 0; i < 3; i++) {
      t.sim.inject(USER, makeFrame({ id: 30 + i }));
      t.clock.advance(HOP);
    }
    t.clock.advance(10 * HOP);
    const snap = t.sim.snapshot().nodes.find((n) => n.id === USER)!;
    assert.equal(snap.airtimeUsedMs, Math.round(airtime * 3));
    assert.ok(!t.drops().some((d) => d.reason === 'DUTY_CYCLE_EXCEEDED'));
    // The third frame still goes out over LoRa too.
    const third = t.hops().filter((h) => h.packetId === packetIdOf(32) && h.fromNodeId === USER);
    assert.ok(third.some((h) => h.linkType === 'LORA_868MHZ'));
  });

  it('PRIO_0 alerts use the separate 10% sub-band budget', () => {
    const t = setup();
    t.sim.inject(COMMAND_CENTER_ID, makeFrame({ id: 40, type: MsgType.GLOBAL_ALERT, priority: Priority.CRITICAL, payloadLen: 60 }));
    t.clock.advance(HOP);
    const cc = t.sim.snapshot().nodes.find((n) => n.id === COMMAND_CENTER_ID)!;
    assert.equal(cc.airtimeUsedMs, 0);
    assert.ok(cc.airtimeCriticalUsedMs > 0);
  });

  it('reset() clears packets and airtime and revives killed nodes', () => {
    const t = setup();
    t.sim.inject(USER, makeFrame({ id: 50 }));
    t.sim.setNodeOnline(GW_MOK, false);
    t.clock.advance(10 * HOP);
    t.sim.reset();
    const snap = t.sim.snapshot();
    assert.ok(snap.nodes.every((n) => n.online && n.airtimeUsedMs === 0 && n.heldPackets === 0));
    assert.equal(t.sim.inject(USER, makeFrame({ id: 50 })).ok, true, 'seen cache cleared');
  });
});

describe('LoRa airtime (Semtech AN1200.13)', () => {
  it('matches reference values', () => {
    assert.ok(Math.abs(loraAirtimeMs(50) - 328.7) < 0.5, `SF9 50 B = ${loraAirtimeMs(50)}`);
    assert.ok(Math.abs(loraAirtimeMs(50, { spreadingFactor: 12 }) - 2301.9) < 0.5);
    assert.ok(Math.abs(loraAirtimeMs(50, { spreadingFactor: 7 }) - 97.5) < 0.5);
  });
});
