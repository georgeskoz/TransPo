import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CONFIG, MemoryDriverStore, StraightLineEta, dispatchParcel, dispatchTaxi, isEligible, scoreParcelCandidate,
  type DriverState, type LatLng, type OfferChannel, type ParcelRequest,
} from '../src/index';

const PARLIAMENT = { lat: 45.4236, lng: -75.7009 }; // Ottawa side
const MUSEUM_OF_HISTORY = { lat: 45.43, lng: -75.7092 }; // Gatineau side, ~900 m away across the river
const RIDEAU_CENTRE = { lat: 45.4255, lng: -75.6925 };
const LANSDOWNE = { lat: 45.4019, lng: -75.6835 };

// Crude river model for tests: crossing between QC (north of ~45.428) and ON costs 15 minutes.
const side = (p: LatLng) => (p.lat > 45.4275 ? 'QC' : 'ON');
const eta = new StraightLineEta(30, (a, b) => (side(a) !== side(b) ? 900 : 0));

function driver(id: string, at: LatLng, over: Partial<DriverState> = {}): DriverState {
  return {
    driver_id: id, ...at, can_drive_taxi: true, can_deliver_parcel: true, active_mode: 'both',
    permits: ['CA-ON-OTTAWA:taxi', 'CA-ON:parcel', 'CA-QC:parcel'], active_trip_type: 'none',
    load_units: 0, capacity_units: 6, waypoints: [], acceptance_rate: 0.9, ...over,
  };
}

function channel(answers: Record<string, 'accepted' | 'declined' | 'timeout'>): OfferChannel & { log: string[] } {
  const log: string[] = [];
  return { log, async offer(id) { log.push(id); return answers[id] ?? 'timeout'; } };
}

const taxiReq = { trip_id: 't1', service_type: 'taxi' as const, pickup: PARLIAMENT, required_permits: ['CA-ON-OTTAWA:taxi'] };

describe('taxi dispatch', () => {
  it('prefers the driver with the shorter road ETA, not the straight-line closest one', async () => {
    const store = new MemoryDriverStore();
    store.upsert(driver('gatineau-close', MUSEUM_OF_HISTORY));
    store.upsert(driver('ottawa-far', LANSDOWNE));
    const ch = channel({ 'gatineau-close': 'accepted', 'ottawa-far': 'accepted' });
    const out = await dispatchTaxi(taxiReq, { store, eta, channel: ch });
    expect(out).toMatchObject({ status: 'matched', driver_id: 'ottawa-far' });
    expect(ch.log[0]).toBe('ottawa-far');
  });

  it('never offers taxi trips to delivery-only drivers or drivers without the pickup permit', async () => {
    const store = new MemoryDriverStore();
    store.upsert(driver('courier', RIDEAU_CENTRE, { can_drive_taxi: false, active_mode: 'parcel' }));
    store.upsert(driver('qc-only', RIDEAU_CENTRE, { permits: ['CA-QC:taxi'] }));
    // Spec bug: `"CA-ON" in '["CA-ON-OTTAWA"]'` is a substring match. Permits are exact here.
    store.upsert(driver('province-only', RIDEAU_CENTRE, { permits: ['CA-ON:taxi'] }));
    const out = await dispatchTaxi(taxiReq, { store, eta, channel: channel({}) });
    expect(out.status).toBe('no_drivers_nearby');
  });

  it('moves to the next driver on decline and releases the lock', async () => {
    const store = new MemoryDriverStore();
    store.upsert(driver('a', RIDEAU_CENTRE));
    store.upsert(driver('b', LANSDOWNE));
    const ch = channel({ a: 'declined', b: 'accepted' });
    const out = await dispatchTaxi(taxiReq, { store, eta, channel: ch });
    expect(ch.log).toEqual(['a', 'b']);
    expect(out).toMatchObject({ status: 'matched', driver_id: 'b' });
    expect(store.lockedBy('a')).toBeUndefined();
    expect(store.lockedBy('b')).toBe('t1');
    expect(store.get('b')?.active_trip_type).toBe('taxi');
  });

  it('skips drivers already locked by another request', async () => {
    const store = new MemoryDriverStore();
    store.upsert(driver('a', RIDEAU_CENTRE));
    await store.tryLock('a', 'other-trip');
    const out = await dispatchTaxi(taxiReq, { store, eta, channel: channel({ a: 'accepted' }) });
    expect(out.status).toBe('no_drivers_nearby');
  });

  it('reports unfulfilled when everyone times out', async () => {
    const store = new MemoryDriverStore();
    store.upsert(driver('a', RIDEAU_CENTRE));
    const out = await dispatchTaxi(taxiReq, { store, eta, channel: channel({}) });
    expect(out).toEqual({ status: 'unfulfilled_retry', offered: ['a'] });
  });

  it('ignores drivers beyond the ring radius', async () => {
    const store = new MemoryDriverStore();
    store.upsert(driver('kanata', { lat: 45.3088, lng: -75.8987 })); // ~20 km away
    const out = await dispatchTaxi(taxiReq, { store, eta, channel: channel({ kanata: 'accepted' }) });
    expect(out.status).toBe('no_drivers_nearby');
  });
});

describe('parcel dispatch and batching', () => {
  const parcel: ParcelRequest = {
    trip_id: 'p1', service_type: 'parcel', parcel_id: 'p1', pickup: RIDEAU_CENTRE, dropoff: LANSDOWNE,
    required_permits: ['CA-ON:parcel'], size_units: 1, is_express: false,
  };

  it('accepts delivery-only couriers but never a driver carrying a passenger', () => {
    expect(isEligible(driver('c', PARLIAMENT, { can_drive_taxi: false, active_mode: 'parcel' }), parcel)).toBe(true);
    expect(isEligible(driver('t', PARLIAMENT, { active_trip_type: 'taxi' }), parcel)).toBe(false);
    expect(isEligible(driver('taxi-mode', PARLIAMENT, { active_mode: 'taxi' }), parcel)).toBe(false);
  });

  it('batches onto a courier already heading the same way when the detour is small', async () => {
    const busy = driver('busy', PARLIAMENT, {
      load_units: 1,
      waypoints: [{ kind: 'dropoff', parcel_id: 'old', lat: 45.4, lng: -75.684 }], // next to Lansdowne
    });
    const s = await scoreParcelCandidate(busy, parcel, eta, DEFAULT_CONFIG);
    expect(s).not.toBeNull();
    expect(s!.batched).toBe(true);
    expect(s!.detour_sec).toBeLessThan(DEFAULT_CONFIG.max_batch_detour_sec);

    const store = new MemoryDriverStore();
    store.upsert(busy);
    store.upsert(driver('idle-far', { lat: 45.445, lng: -75.65 }, { active_mode: 'parcel', can_drive_taxi: false }));
    const out = await dispatchParcel(parcel, { store, eta, channel: channel({ busy: 'accepted', 'idle-far': 'accepted' }) });
    expect(out).toMatchObject({ status: 'matched', driver_id: 'busy', batched: true });
  });

  it('puts an express parcel ahead of the stops a courier already has, one express at a time', async () => {
    const busy = driver('busy', PARLIAMENT, { load_units: 1, waypoints: [{ kind: 'dropoff', parcel_id: 'old', ...LANSDOWNE }] });
    expect(await scoreParcelCandidate(busy, { ...parcel, is_express: true }, eta, DEFAULT_CONFIG)).toMatchObject({ batched: true, route: [1, 2, 0] });
    const withExpress = driver('e', PARLIAMENT, { load_units: 1, waypoints: [{ kind: 'dropoff', parcel_id: 'old', express: true, ...LANSDOWNE }] });
    expect(await scoreParcelCandidate(withExpress, { ...parcel, is_express: true }, eta, DEFAULT_CONFIG)).toBeNull();
    // A standard parcel may join, but only after the express drop-off.
    const joined = await scoreParcelCandidate(withExpress, parcel, eta, { ...DEFAULT_CONFIG, max_batch_detour_sec: 5000 });
    expect(joined!.route![0]).toBe(0);
  });

  it('respects capacity in size units', async () => {
    const full = driver('full', PARLIAMENT, { load_units: 5, capacity_units: 6, waypoints: [{ kind: 'dropoff', parcel_id: 'old', ...LANSDOWNE }] });
    expect(await scoreParcelCandidate(full, { ...parcel, size_units: 2 }, eta, DEFAULT_CONFIG)).toBeNull();
  });

  it('refuses a batch that would delay an existing customer too much', async () => {
    // Existing dropoff is right here; new parcel goes across the river (15 min penalty each way).
    const busy = driver('busy', PARLIAMENT, { load_units: 1, waypoints: [{ kind: 'dropoff', parcel_id: 'old', ...RIDEAU_CENTRE }] });
    const crossRiver = { ...parcel, pickup: MUSEUM_OF_HISTORY, dropoff: { lat: 45.45, lng: -75.72 } };
    expect(await scoreParcelCandidate(busy, crossRiver, eta, { ...DEFAULT_CONFIG, max_batch_detour_sec: 5000 })).toMatchObject({
      // Only insertion allowed is after the existing dropoff, so the old customer isn't delayed.
      route: [0, 1, 2],
    });
  });
});
