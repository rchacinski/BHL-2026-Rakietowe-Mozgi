// Minimal Jest/Vitest-style `expect` on top of node:assert, so the whole repo runs on ONE test
// runner (`node:test` via tsx) without Vitest. Vitest 3 does not list Vite 8 as a peer
// dependency, which would break `npm install` (ERESOLVE) after the merge.

import assert from 'node:assert/strict';

type Ctor = abstract new (...args: never[]) => unknown;

function fail(message: string): never {
  throw new assert.AssertionError({ message });
}

function deepEquals(a: unknown, b: unknown): boolean {
  try {
    assert.deepStrictEqual(a, b);
    return true;
  } catch {
    try {
      assert.deepEqual(a, b);
      return true;
    } catch {
      return false;
    }
  }
}

function show(v: unknown): string {
  try {
    return typeof v === 'string' ? JSON.stringify(v) : String(JSON.stringify(v) ?? v);
  } catch {
    return String(v);
  }
}

function matchers(actual: unknown, negate: boolean) {
  const check = (ok: boolean, msg: string) => {
    if (negate ? ok : !ok) fail(`${negate ? 'NOT: ' : ''}${msg}`);
  };
  const num = () => actual as number;
  return {
    toBe: (e: unknown) => check(Object.is(actual, e), `expected ${show(actual)} to be ${show(e)}`),
    toEqual: (e: unknown) => check(deepEquals(actual, e), `expected ${show(actual)} to equal ${show(e)}`),
    toBeCloseTo: (e: number, digits = 2) =>
      check(Math.abs(num() - e) < Math.pow(10, -digits) / 2, `expected ${num()} to be close to ${e}`),
    toBeGreaterThan: (e: number) => check(num() > e, `expected ${num()} > ${e}`),
    toBeGreaterThanOrEqual: (e: number) => check(num() >= e, `expected ${num()} >= ${e}`),
    toBeLessThan: (e: number) => check(num() < e, `expected ${num()} < ${e}`),
    toBeLessThanOrEqual: (e: number) => check(num() <= e, `expected ${num()} <= ${e}`),
    toBeNull: () => check(actual === null, `expected ${show(actual)} to be null`),
    toBeUndefined: () => check(actual === undefined, `expected ${show(actual)} to be undefined`),
    toBeDefined: () => check(actual !== undefined, 'expected value to be defined'),
    toBeTruthy: () => check(Boolean(actual), `expected ${show(actual)} to be truthy`),
    toBeFalsy: () => check(!actual, `expected ${show(actual)} to be falsy`),
    toHaveLength: (n: number) =>
      check((actual as { length?: number })?.length === n, `expected length ${(actual as { length?: number })?.length} to be ${n}`),
    toContain: (x: unknown) =>
      check(Boolean((actual as { includes?: (v: unknown) => boolean })?.includes?.(x)), `expected ${show(actual)} to contain ${show(x)}`),
    toMatch: (r: RegExp | string) =>
      check(typeof r === 'string' ? String(actual).includes(r) : r.test(String(actual)), `expected ${show(actual)} to match ${String(r)}`),
    toThrow: (expected?: Ctor | RegExp | string) => {
      let error: unknown;
      let threw = false;
      try {
        (actual as () => unknown)();
      } catch (e) {
        threw = true;
        error = e;
      }
      const message = String((error as Error | undefined)?.message ?? '');
      const matches =
        expected === undefined ||
        (typeof expected === 'string' && message.includes(expected)) ||
        (expected instanceof RegExp && expected.test(message)) ||
        (typeof expected === 'function' && error instanceof expected);
      check(threw && matches, `expected function to throw ${expected ? String(expected) : ''} (got ${String(error)})`);
    },
  };
}

export function expect(actual: unknown) {
  return Object.assign(matchers(actual, false), { not: matchers(actual, true) });
}
