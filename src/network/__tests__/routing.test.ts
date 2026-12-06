import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { orderPlaces, planRoute, RoutingGraph, type Place, type RouteLink, type RouteNode } from '../routing';

// Linia północ–południe: telefony P1, P2 → brama G1 → G2 → G3 → Sztab CC.
// Adresat T siedzi 2 przeskoki Bluetooth od G3 (przez P3).
const node = (id: string, type: RouteNode['type'], lat: number, online = true): RouteNode => ({ id, type, lat, lon: 21.0, online });
const ble = (a: string, b: string): RouteLink => ({ a, b, type: 'BLE_P2P' });
const lora = (a: string, b: string): RouteLink => ({ a, b, type: 'LORA_868MHZ' });

function graph(offline: string[] = []) {
  const nodes = [
    node('P1', 'CITIZEN_PHONE', 52.15),
    node('P2', 'CITIZEN_PHONE', 52.16),
    node('G1', 'LORA_GATEWAY', 52.17),
    node('G2', 'LORA_GATEWAY', 52.21),
    node('G3', 'LORA_GATEWAY', 52.25),
    node('CC', 'COMMAND_CENTER', 52.29),
    node('P3', 'CITIZEN_PHONE', 52.251),
    node('T', 'CITIZEN_PHONE', 52.252),
    node('LONE', 'CITIZEN_PHONE', 52.4),
  ].map((n) => ({ ...n, online: !offline.includes(n.id) }));
  const links = [ble('P1', 'P2'), ble('P2', 'G1'), lora('G1', 'G2'), lora('G2', 'G3'), lora('G3', 'CC'), ble('G3', 'P3'), ble('P3', 'T')];
  return new RoutingGraph(nodes, links);
}

const HOME: Place = { kind: 'home', label: 'Dom', lat: 52.21, lon: 21.0 }; // najbliżej G2
const WORK: Place = { kind: 'work', label: 'Praca', lat: 52.25, lon: 21.0 }; // najbliżej G3

const SAT_EVENING = new Date(2026, 11, 5, 20); // sobota 20:00
const MON_MORNING = new Date(2026, 11, 7, 10); // poniedziałek 10:00

describe('orderPlaces', () => {
  it('in working hours puts school/work before home', () => {
    assert.deepEqual(
      orderPlaces([HOME, WORK], MON_MORNING).map((p) => p.kind),
      ['work', 'home'],
    );
  });
  it('in the evening and at weekends puts home first', () => {
    assert.deepEqual(
      orderPlaces([WORK, HOME], SAT_EVENING).map((p) => p.kind),
      ['home', 'work'],
    );
  });
});

describe('RoutingGraph', () => {
  it('uses Bluetooth only to reach the nearest gateway', () => {
    assert.deepEqual(graph().pathToBackbone('P1'), ['P1', 'P2', 'G1']);
  });
  it('backbone path goes through gateways only', () => {
    assert.deepEqual(graph().backbonePath('G1', 'CC'), ['G1', 'G2', 'G3', 'CC']);
  });
  it('local delivery is limited in hops', () => {
    assert.deepEqual(graph().localDelivery('G3', 'T'), ['G3', 'P3', 'T']);
    assert.equal(graph().localDelivery('G3', 'T', 1), null);
  });
});

describe('planRoute', () => {
  it('report: phone → nearest gateway → LoRa → command centre', () => {
    const plan = planRoute(graph(), 'P1', { kind: 'node', nodeId: 'CC' });
    assert.deepEqual(plan, { path: ['P1', 'P2', 'G1', 'G2', 'G3', 'CC'], waits: false });
  });

  it('DM: recipient not at the first place → tries the next place', () => {
    const plan = planRoute(graph(), 'P1', { kind: 'user', nodeId: 'T', places: [HOME, WORK] }, SAT_EVENING);
    assert.ok(plan);
    assert.deepEqual(plan.path, ['P1', 'P2', 'G1', 'G2', 'G3', 'P3', 'T']);
    assert.equal(plan.waits, false);
    assert.equal(plan.place?.kind, 'work');
  });

  it('DM: recipient nowhere to be found → waits at the gateway of the most likely place', () => {
    const plan = planRoute(graph(['T']), 'P1', { kind: 'user', nodeId: 'T', places: [HOME, WORK] }, SAT_EVENING);
    assert.ok(plan);
    assert.deepEqual(plan.path, ['P1', 'P2', 'G1', 'G2']);
    assert.equal(plan.waits, true);
    assert.equal(plan.place?.kind, 'home');
  });

  it('DM: recipient right next to the sender → straight over Bluetooth, places are not needed', () => {
    const plan = planRoute(graph(), 'P3', { kind: 'user', nodeId: 'T', places: [HOME] }, SAT_EVENING);
    assert.deepEqual(plan, { path: ['P3', 'T'], waits: false, via: 'nearby' });
  });

  it('DM: recipient in the area of the sender’s gateway → delivered there', () => {
    const plan = planRoute(graph(), 'G3', { kind: 'user', nodeId: 'T', places: [HOME] }, SAT_EVENING);
    assert.deepEqual(plan, { path: ['G3', 'P3', 'T'], waits: false, via: 'nearby' });
  });

  it('DM: recipient online but away from all places → last position reported to the network', () => {
    const plan = planRoute(graph(), 'P1', { kind: 'user', nodeId: 'T', places: [HOME] }, SAT_EVENING);
    assert.ok(plan);
    assert.equal(plan.waits, false);
    assert.equal(plan.via, 'lastSeen');
    assert.deepEqual(plan.path.slice(-3), ['G3', 'P3', 'T']);
  });

  it('a failed gateway on the backbone means no route (store & forward on the phone)', () => {
    assert.equal(planRoute(graph(['G2']), 'P1', { kind: 'node', nodeId: 'CC' }), null);
  });

  it('isolated phone has no route', () => {
    assert.equal(planRoute(graph(), 'LONE', { kind: 'node', nodeId: 'CC' }), null);
  });
});
