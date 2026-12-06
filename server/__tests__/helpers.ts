import { MsgType, Priority } from '../../src/shared/contracts';
import { HEADER_LEN, SIGNATURE_LEN } from '../../src/network/frameHeader';
import type { Clock } from '../meshSimulator';

/** Builds a structurally valid OMNI-BIN-v1 frame (payload/signature bytes are dummies). */
export function makeFrame(opts: {
  id: number;
  type?: MsgType;
  priority?: Priority;
  ttl?: number;
  payloadLen?: number;
}): Uint8Array {
  const type = opts.type ?? MsgType.HAZARD_REPORT;
  const priority = opts.priority ?? Priority.HIGH;
  const ttl = opts.ttl ?? 5;
  const payloadLen = opts.payloadLen ?? 8;
  const trailer = type === MsgType.GLOBAL_ALERT ? SIGNATURE_LEN : 0;
  const frame = new Uint8Array(HEADER_LEN + payloadLen + trailer);
  const view = new DataView(frame.buffer);
  frame[0] = (type << 4) | 0x1;
  frame[1] = (ttl << 2) | priority;
  view.setUint32(2, 0xaeaeaeae, false);
  view.setUint32(6, opts.id, false);
  frame.set([0x7f, 0x9a, 0x3c, 0x12, 0xb4, 0xe0], 10);
  frame.fill(0xff, 16, 22);
  view.setUint32(22, 1_765_000_000, false);
  view.setInt32(26, Math.round(52.2297 * 1e6), false);
  view.setInt32(30, Math.round(21.0122 * 1e6), false);
  frame[34] = 0x01;
  frame[35] = payloadLen;
  return frame;
}

export function packetIdOf(id: number): string {
  return 'aeaeaeae' + id.toString(16).padStart(8, '0');
}

/** Deterministic clock: timers run only when `advance` is called. */
export class ManualClock implements Clock {
  t = 1_765_000_000_000;
  private seq = 0;
  private timers: { at: number; seq: number; fn: () => void }[] = [];

  now(): number {
    return this.t;
  }

  setTimeout(fn: () => void, ms: number): unknown {
    this.timers.push({ at: this.t + Math.max(0, ms), seq: this.seq++, fn });
    return this.seq;
  }

  advance(ms: number): void {
    const end = this.t + ms;
    for (;;) {
      let idx = -1;
      for (let i = 0; i < this.timers.length; i++) {
        const tm = this.timers[i];
        if (tm.at > end) continue;
        if (idx < 0 || tm.at < this.timers[idx].at || (tm.at === this.timers[idx].at && tm.seq < this.timers[idx].seq)) idx = i;
      }
      if (idx < 0) break;
      const [tm] = this.timers.splice(idx, 1);
      this.t = tm.at;
      tm.fn();
    }
    this.t = end;
  }
}
