import { describe, expect, it, vi } from 'vitest';
import { OfferBroker, canTransition, nextDriverStatus, type OfferSink } from '../src/index';

function sink(connected = true) {
  const sent: string[] = [];
  const withdrawn: string[] = [];
  const s: OfferSink = {
    sendOffer: (d, o) => { sent.push(`${d}:${o.trip_id}`); return connected; },
    withdrawOffer: (d, t, r) => { withdrawn.push(`${d}:${t}:${r}`); },
  };
  return { s, sent, withdrawn };
}

describe('OfferBroker', () => {
  it('resolves with the driver answer', async () => {
    const { s } = sink();
    const b = new OfferBroker(s);
    const p = b.offer('d1', { trip_id: 't1', eta_sec: 60 }, 15);
    expect(b.respond('d2', 't1', true)).toBe(false); // someone else cannot answer
    expect(b.respond('d1', 't1', true)).toBe(true);
    await expect(p).resolves.toBe('accepted');
    expect(b.respond('d1', 't1', true)).toBe(false); // late duplicate
  });

  it('times out and withdraws the offer', async () => {
    vi.useFakeTimers();
    const { s, withdrawn } = sink();
    const b = new OfferBroker(s);
    const p = b.offer('d1', { trip_id: 't1', eta_sec: 60 }, 15);
    vi.advanceTimersByTime(15_000);
    await expect(p).resolves.toBe('timeout');
    expect(withdrawn).toEqual(['d1:t1:timeout']);
    vi.useRealTimers();
  });

  it('counts an unreachable driver as a decline without waiting', async () => {
    const b = new OfferBroker(sink(false).s);
    await expect(b.offer('d1', { trip_id: 't1', eta_sec: 60 }, 15)).resolves.toBe('declined');
  });

  it('stops offering a cancelled trip', async () => {
    const { s, sent, withdrawn } = sink();
    const b = new OfferBroker(s);
    const p = b.offer('d1', { trip_id: 't1', eta_sec: 60 }, 15);
    b.cancelTrip('t1');
    await expect(p).resolves.toBe('declined');
    await expect(b.offer('d2', { trip_id: 't1', eta_sec: 60 }, 15)).resolves.toBe('declined');
    expect(sent).toEqual(['d1:t1']);
    expect(withdrawn).toEqual(['d1:t1:trip_cancelled']);
  });

  it('treats a disconnect as a timeout', async () => {
    const b = new OfferBroker(sink().s);
    const p = b.offer('d1', { trip_id: 't1', eta_sec: 60 }, 15);
    b.driverGone('d1');
    await expect(p).resolves.toBe('timeout');
  });
});

describe('trip status rules', () => {
  it('walks taxi and parcel trips in order', () => {
    expect(nextDriverStatus('taxi', 'matched')).toBe('arrived');
    expect(nextDriverStatus('taxi', 'arrived')).toBe('in_progress');
    expect(nextDriverStatus('parcel', 'arrived')).toBe('picked_up');
    expect(nextDriverStatus('parcel', 'picked_up')).toBe('completed');
    expect(nextDriverStatus('taxi', 'completed')).toBeNull();
  });

  it('blocks skipped steps and wrong actors', () => {
    expect(canTransition('taxi', 'matched', 'completed', 'driver')).toBe(false);
    expect(canTransition('taxi', 'arrived', 'picked_up', 'driver')).toBe(false);
    expect(canTransition('taxi', 'requested', 'matched', 'driver')).toBe(false);
    expect(canTransition('taxi', 'requested', 'matched', 'system')).toBe(true);
  });

  it('lets the rider cancel only before pickup', () => {
    expect(canTransition('taxi', 'requested', 'cancelled', 'rider')).toBe(true);
    expect(canTransition('taxi', 'arrived', 'cancelled', 'rider')).toBe(true);
    expect(canTransition('taxi', 'in_progress', 'cancelled', 'rider')).toBe(false);
    expect(canTransition('parcel', 'picked_up', 'cancelled', 'rider')).toBe(false);
  });
});
