import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MsgType, Priority } from '../../shared/contracts';
import { bytesToHex, hexToBytes, parseFrameHeader, validateFrame, withTtl, MAX_FRAME_LEN } from '../frameHeader';
import { parseClientMessage } from '../meshProtocol';
import { LruSet } from '../lruSet';
import { makeFrame, packetIdOf } from '../../../server/__tests__/helpers';

describe('frameHeader', () => {
  it('parses the 36-byte header (big-endian, bit 0 = LSB)', () => {
    const f = makeFrame({ id: 0x1234, type: MsgType.P2P_DM, priority: Priority.LOW, ttl: 5, payloadLen: 50 });
    const h = parseFrameHeader(f);
    assert.equal(f[0], 0x41);
    assert.equal(f[1], (5 << 2) | 3);
    assert.equal(h.version, 1);
    assert.equal(h.type, MsgType.P2P_DM);
    assert.equal(h.priority, Priority.LOW);
    assert.equal(h.ttl, 5);
    assert.equal(h.packetId, packetIdOf(0x1234));
    assert.equal(h.senderHex, '7f9a3c12b4e0');
    assert.equal(h.isBroadcast, true);
    assert.equal(h.timestamp, 1_765_000_000);
    assert.equal(h.expectedLength, 86);
  });

  it('accounts for the 64-byte signature trailer on GLOBAL_ALERT', () => {
    const f = makeFrame({ id: 1, type: MsgType.GLOBAL_ALERT, priority: Priority.CRITICAL, payloadLen: 150 });
    assert.equal(f.length, 250);
    assert.equal(validateFrame(f).ok, true);
  });

  it('rejects malformed frames', () => {
    assert.equal(validateFrame(new Uint8Array(20)).ok, false);
    assert.equal(validateFrame(new Uint8Array(MAX_FRAME_LEN + 1)).ok, false);
    const tooLongPayload = makeFrame({ id: 1, type: MsgType.HAZARD_REPORT, payloadLen: 65 });
    assert.match((validateFrame(tooLongPayload) as any).reason, /exceeds limit/);
    const wrongVersion = makeFrame({ id: 1 });
    wrongVersion[0] = (MsgType.HAZARD_REPORT << 4) | 0x2;
    assert.equal(validateFrame(wrongVersion).ok, false);
    const unknownType = makeFrame({ id: 1 });
    unknownType[0] = (0x9 << 4) | 0x1;
    assert.equal(validateFrame(unknownType).ok, false);
  });

  it('withTtl only rewrites byte 1 and keeps the priority bits', () => {
    const f = makeFrame({ id: 1, priority: Priority.MEDIUM, type: MsgType.RESOURCE_UPDATE, ttl: 5 });
    const g = withTtl(f, 4);
    assert.notEqual(g, f);
    assert.equal(parseFrameHeader(g).ttl, 4);
    assert.equal(parseFrameHeader(g).priority, Priority.MEDIUM);
    assert.equal(bytesToHex(g.subarray(2)), bytesToHex(f.subarray(2)));
    assert.equal(f[1] >> 2, 5, 'original untouched');
    assert.throws(() => withTtl(f, 64));
  });

  it('hex round-trip', () => {
    const f = makeFrame({ id: 99 });
    assert.deepEqual(hexToBytes(bytesToHex(f)), f);
    assert.throws(() => hexToBytes('abc'));
    assert.throws(() => hexToBytes('zz'));
  });
});

describe('meshProtocol.parseClientMessage', () => {
  it('accepts valid messages and rejects junk', () => {
    assert.deepEqual(parseClientMessage('{"type":"TOGGLE_NODE_STATUS","nodeId":"GW-WOLA","online":false}'), {
      type: 'TOGGLE_NODE_STATUS',
      nodeId: 'GW-WOLA',
      online: false,
    });
    assert.equal(parseClientMessage('{"type":"REGISTER_NODE","role":"CITIZEN_PHONE","lat":52.2}')!, null, 'lat without lon');
    assert.equal(parseClientMessage('{"type":"REGISTER_NODE","role":"ADMIN"}'), null);
    assert.equal(parseClientMessage('{"type":"MOVE_NODE","nodeId":"x","lat":200,"lon":0}'), null);
    assert.equal(parseClientMessage('not json'), null);
    assert.equal(parseClientMessage('{"type":"DROP_TABLES"}'), null);
  });
});

describe('LruSet', () => {
  it('evicts the oldest entry beyond capacity', () => {
    const s = new LruSet<string>(2);
    s.add('a');
    s.add('b');
    s.add('c');
    assert.equal(s.has('a'), false);
    assert.equal(s.has('b') && s.has('c'), true);
    assert.equal(s.size, 2);
  });
});
