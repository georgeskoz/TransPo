import { describe, expect, it } from 'vitest';
import { StraightLineEta, planRun, type RunParcel } from '../src/index';

const eta = new StraightLineEta(30);
// Points along one street, heading east.
const at = (km: number) => ({ lat: 45.42, lng: -75.7 + km * 0.0128 });
const p = (id: string, from: number, to: number, over: Partial<RunParcel> = {}): RunParcel => ({ id, pickup: at(from), dropoff: at(to), picked_up: false, ...over });
const order = async (origin: number | null, list: RunParcel[]) =>
  (await planRun(origin == null ? null : at(origin), list, eta)).map((s) => `${s.kind === 'pickup' ? '+' : '-'}${s.parcel_id}`).join(' ');

describe('planRun', () => {
  it('collects several parcels on the way before dropping them off', async () => {
    expect(await order(0, [p('a', 1, 10), p('b', 2, 8), p('c', 3, 9)])).toBe('+a +b +c -b -c -a');
  });

  it('five parcels aboard: nearest drop-off first', async () => {
    const list = [5, 2, 9, 1, 7].map((km, i) => p(String(i), 0, km, { picked_up: true }));
    expect(await order(0, list)).toBe('-3 -1 -0 -4 -2');
  });

  it('express goes first even when it is out of the way', async () => {
    expect(await order(0, [p('a', 0, 1, { picked_up: true }), p('x', 5, 8, { express: true }), p('b', 0, 2, { picked_up: true })])).toMatch(/^\+x -x /);
    expect(await order(0, [p('a', 0, 1, { picked_up: true }), p('x', 0, 8, { express: true, picked_up: true })])).toBe('-x -a');
  });

  it('finishes the pickup the courier is standing at first', async () => {
    expect(await order(0, [p('x', 5, 8, { express: true }), p('a', 0, 1, { arrived: true })])).toBe('+a +x -x -a');
    expect(await order(0, [p('a', 0, 1, { picked_up: true }), p('x', 0, 8, { express: true, arrived: true })])).toBe('+x -x -a');
  });

  it('never drops off before the pickup, and works without a position', async () => {
    const out = (await order(null, [p('a', 9, 1), p('b', 3, 6), p('c', 5, 2)])).split(' ');
    expect(out).toHaveLength(6);
    for (const id of 'abc') expect(out.indexOf(`+${id}`)).toBeLessThan(out.indexOf(`-${id}`));
    expect(await order(null, [])).toBe('');
  });
});
