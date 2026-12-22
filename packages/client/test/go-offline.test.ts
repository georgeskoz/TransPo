import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../src/index';
import { createGoOffline } from '../src/go-offline';

const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
function setup(send: () => Promise<unknown>, stored = '') {
  const seen: boolean[] = [];
  const s = { v: stored };
  const go = createGoOffline({ send, load: async () => s.v, save: async (v) => { s.v = v; }, onPending: (p) => seen.push(p), retryMs: 5 });
  return { go, seen, s };
}

describe('go offline', () => {
  it('is done once the server confirms', async () => {
    const { go, seen, s } = setup(async () => ({ active_mode: 'offline' }));
    await go.goOffline();
    expect(seen).toEqual([true, false]);
    expect(s.v).toBe('0');
  });

  it('stays offline and keeps trying while the server is down (tunnel error, no network)', async () => {
    const send = vi.fn()
      .mockRejectedValueOnce(new ApiError(530, 'request_failed'))
      .mockRejectedValueOnce(new TypeError('Network request failed'))
      .mockResolvedValue({});
    const { go, seen, s } = setup(send);
    await go.goOffline(); // does not reject: the driver is offline on the phone
    expect(seen).toEqual([true]);
    expect(s.v).toBe('1');
    await tick();
    expect(send).toHaveBeenCalledTimes(3);
    expect(seen).toEqual([true, false]);
  });

  it('carries on after an app restart', async () => {
    const send = vi.fn().mockResolvedValue({});
    const { go, seen } = setup(send, '1');
    await go.resume();
    expect(send).toHaveBeenCalledTimes(1);
    expect(seen).toEqual([true, false]);
  });

  it('never sends offline after the driver went online again', async () => {
    let fail!: (e: Error) => void;
    const send = vi.fn(() => new Promise((_, reject) => { fail = reject; }));
    const { go, seen } = setup(send);
    const first = go.goOffline();
    const cancelled = go.cancel();
    fail(new TypeError('Network request failed'));
    await cancelled; await first; await tick();
    expect(send).toHaveBeenCalledTimes(1);
    expect(seen).toEqual([true, false]);
  });

  it('reports a refusal instead of retrying it', async () => {
    const send = vi.fn().mockRejectedValue(new ApiError(401, 'unauthenticated'));
    const { go, seen } = setup(send);
    await expect(go.goOffline()).rejects.toMatchObject({ status: 401 });
    await tick();
    expect(send).toHaveBeenCalledTimes(1);
    expect(seen).toEqual([true, false]);
  });
});
