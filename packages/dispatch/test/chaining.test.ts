// Offer cascade and taxi trip chaining (Mr. Kozah 2026-12-14): the closest driver gets 20 s, then
// the next closest; a driver finishing a ride near the pickup can get the next one before the drop-off.
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CONFIG, MemoryDriverStore, StraightLineEta, dispatchParcel, dispatchTaxi, findCandidates, isChainable,
  type DriverState, type LatLng, type OfferChannel, type OfferPayload, type ParcelRequest,
} from '../src/index';

const PARLIAMENT = { lat: 45.4236, lng: -75.7009 }; // the new pickup
const RIDEAU_CENTRE = { lat: 45.4255, lng: -75.6925 }; // ~700 m from it
const LANSDOWNE = { lat: 45.4019, lng: -75.6835 }; // ~2.8 km
const BANK_HERON = { lat: 45.385, lng: -75.6925 }; // ~4.3 km south
const ORLEANS = { lat: 45.4688, lng: -75.5157 }; // ~15 km east
const eta = new StraightLineEta(30);

function driver(id: string, at: LatLng, over: Partial<DriverState> = {}): DriverState {
  return {
    driver_id: id, ...at, can_drive_taxi: true, can_deliver_parcel: true, active_mode: 'taxi',
    permits: ['CA-ON-OTTAWA:taxi', 'CA-ON:parcel'], active_trip_type: 'none',
    load_units: 0, capacity_units: 6, waypoints: [], acceptance_rate: 0.9, ...over,
  };
}
/** A driver with a taxi passenger aboard, heading to `drop`. */
const onTrip = (id: string, at: LatLng, drop: LatLng, over: Partial<DriverState> = {}) =>
  driver(id, at, { active_trip_type: 'taxi', waypoints: [{ ...drop, kind: 'dropoff', parcel_id: `ride-of-${id}` }], ...over });

function channel(answers: Record<string, 'accepted' | 'declined' | 'timeout'>) {
  const log: { id: string; payload: OfferPayload; timeout: number }[] = [];
  const ch: OfferChannel = { async offer(id, payload, timeout) { log.push({ id, payload, timeout }); return answers[id] ?? 'timeout'; } };
  return { ch, log, ids: () => log.map((l) => l.id) };
}

const req = { trip_id: 't1', service_type: 'taxi' as const, pickup: PARLIAMENT, required_permits: ['CA-ON-OTTAWA:taxi'] };

describe('offer cascade', () => {
  it('gives each driver 20 seconds, closest first, and moves on after a decline or a timeout', async () => {
    expect(DEFAULT_CONFIG.offer_timeout_sec).toBe(20);
    const store = new MemoryDriverStore();
    store.upsert(driver('far', LANSDOWNE));
    store.upsert(driver('close', RIDEAU_CENTRE));
    store.upsert(driver('mid', { lat: 45.415, lng: -75.69 }));
    const { ch, log, ids } = channel({ close: 'declined', mid: 'timeout', far: 'accepted' });
    const out = await dispatchTaxi(req, { store, eta, channel: ch });
    expect(ids()).toEqual(['close', 'mid', 'far']);
    expect(log.every((l) => l.timeout === 20)).toBe(true);
    expect(out).toMatchObject({ status: 'matched', driver_id: 'far' });
    expect(store.lockedBy('close')).toBeUndefined();
    expect(store.lockedBy('mid')).toBeUndefined();
  });

  it('uses the offer time set for the market', async () => {
    const store = new MemoryDriverStore();
    store.upsert(driver('a', RIDEAU_CENTRE));
    const { ch, log } = channel({ a: 'accepted' });
    await dispatchTaxi(req, { store, eta, channel: ch }, { ...DEFAULT_CONFIG, offer_timeout_sec: 30 });
    expect(log[0]!.timeout).toBe(30);
  });
});

describe('taxi trip chaining', () => {
  it('offers the ride first to a driver dropping off next to the pickup when they will get there sooner', async () => {
    const store = new MemoryDriverStore();
    // Passenger aboard, 1 km from their drop-off at Rideau Centre, 700 m from the new pickup.
    store.upsert(onTrip('finishing', { lat: 45.434, lng: -75.69 }, RIDEAU_CENTRE));
    store.upsert(driver('free-far', LANSDOWNE));
    const { ch, log, ids } = channel({ finishing: 'accepted' });
    const out = await dispatchTaxi(req, { store, eta, channel: ch });
    expect(ids()).toEqual(['finishing']);
    expect(log[0]!.payload).toMatchObject({ trip_id: 't1', chained: true });
    // to drop-off (~120 s) + 60 s to let the passenger out + drop-off to pickup (~85 s)
    expect(out).toMatchObject({ status: 'matched', driver_id: 'finishing', chained: true });
    expect((out as { eta_sec: number }).eta_sec).toBeGreaterThan(200);
    expect((out as { eta_sec: number }).eta_sec).toBeLessThan(320);
  });

  it('prefers a free driver who is closer, and falls back to the chained one after a decline', async () => {
    const store = new MemoryDriverStore();
    store.upsert(onTrip('finishing', LANSDOWNE, RIDEAU_CENTRE)); // ~6 min from the drop-off
    store.upsert(driver('free-close', { lat: 45.427, lng: -75.695 }));
    const { ch, log, ids } = channel({ 'free-close': 'declined', finishing: 'accepted' });
    const out = await dispatchTaxi(req, { store, eta, channel: ch });
    expect(ids()).toEqual(['free-close', 'finishing']);
    expect(log[0]!.payload.chained).toBeUndefined();
    expect(out).toMatchObject({ status: 'matched', driver_id: 'finishing', chained: true });
  });

  it('finds a chained driver by their drop-off even when they are beyond the position scan', async () => {
    const store = new MemoryDriverStore();
    store.upsert(onTrip('south', BANK_HERON, RIDEAU_CENTRE));
    const cfg = { ...DEFAULT_CONFIG, max_ring_k: 2 }; // the scan alone reaches ~1.6 km
    expect((await findCandidates(req, store, cfg)).map((d) => d.driver_id)).toEqual(['south']);
    // Same through the drop-off index when the market sets a radius.
    expect((await findCandidates(req, store, { ...cfg, chain_radius_m: 1500 })).map((d) => d.driver_id)).toEqual(['south']);
    const { ch, ids } = channel({ south: 'accepted' });
    expect(await dispatchTaxi(req, { store, eta, channel: ch }, cfg)).toMatchObject({ status: 'matched', driver_id: 'south', chained: true });
    expect(ids()).toEqual(['south']);
  });

  it('has no distance limit by default: a long ride ending anywhere can still get the offer, after anyone sooner', async () => {
    const store = new MemoryDriverStore();
    store.upsert(onTrip('long-ride', ORLEANS, LANSDOWNE)); // ~15 km to go, drop-off 2.8 km from the pickup
    store.upsert(driver('free', LANSDOWNE));
    const { ch, ids } = channel({ 'long-ride': 'accepted' });
    expect(await dispatchTaxi(req, { store, eta, channel: ch })).toMatchObject({ status: 'matched', driver_id: 'long-ride', chained: true });
    expect(ids()).toEqual(['free', 'long-ride']);
    // Limits still work when a market or the code sets them.
    const limited = channel({ 'long-ride': 'accepted' });
    await dispatchTaxi({ ...req, trip_id: 't2' }, { store, eta, channel: limited.ch }, { ...DEFAULT_CONFIG, chain_max_remaining_sec: 600 });
    expect(limited.ids()).toEqual(['free']);
  });

  it('chains one ride ahead, with the pickup licence and in taxi mode, within a radius only when one is set', () => {
    const near = onTrip('d', RIDEAU_CENTRE, RIDEAU_CENTRE);
    expect(isChainable(near, req)).toBe(true);
    expect(isChainable(onTrip('d', ORLEANS, ORLEANS), req)).toBe(true); // drop-off 15 km away: no limit by default
    expect(isChainable(onTrip('d', LANSDOWNE, LANSDOWNE), req, { ...DEFAULT_CONFIG, chain_radius_m: 1500 })).toBe(false); // 2.8 km
    expect(isChainable(onTrip('d', LANSDOWNE, LANSDOWNE), req, { ...DEFAULT_CONFIG, chain_radius_m: 3000 })).toBe(true);
    expect(isChainable(near, req, { ...DEFAULT_CONFIG, chain_enabled: false })).toBe(false);
    // Already has the next ride queued behind this one.
    expect(isChainable({ ...near, waypoints: [near.waypoints[0]!, { ...PARLIAMENT, kind: 'pickup', parcel_id: 'x' }, { ...LANSDOWNE, kind: 'dropoff', parcel_id: 'x' }] }, req)).toBe(false);
    // Still on the way to their current pickup (passenger not aboard yet).
    expect(isChainable({ ...near, waypoints: [{ ...RIDEAU_CENTRE, kind: 'pickup', parcel_id: 'y' }, near.waypoints[0]!] }, req)).toBe(false);
    expect(isChainable({ ...near, permits: ['CA-QC:taxi'] }, req)).toBe(false);
    expect(isChainable({ ...near, active_mode: 'parcel' }, req)).toBe(false);
    // Quebec taxi bringing an Ottawa rider back to Quebec: allowed only through the return-pickup rule.
    const qc = { ...near, permits: ['CA-QC:taxi'] };
    expect(isChainable(qc, { ...req, alternative_permits: [['CA-QC:taxi']] })).toBe(true);
  });

  it('keeps local drivers first: a chained cross-border taxi gets the same penalty as a free one', async () => {
    const store = new MemoryDriverStore();
    store.upsert(onTrip('qc-finishing', RIDEAU_CENTRE, RIDEAU_CENTRE, { permits: ['CA-QC:taxi'] }));
    store.upsert(driver('ottawa-free', LANSDOWNE));
    const { ch, ids } = channel({});
    await dispatchTaxi({ ...req, alternative_permits: [['CA-QC:taxi']] }, { store, eta, channel: ch });
    expect(ids()).toEqual(['ottawa-free', 'qc-finishing']);
  });

  it('never chains parcels onto a taxi carrying a passenger', async () => {
    const store = new MemoryDriverStore();
    store.upsert(onTrip('finishing', RIDEAU_CENTRE, RIDEAU_CENTRE, { active_mode: 'both' }));
    const parcel: ParcelRequest = {
      trip_id: 'p1', service_type: 'parcel', parcel_id: 'p1', pickup: PARLIAMENT, dropoff: LANSDOWNE,
      required_permits: [], size_units: 1, is_express: false,
    };
    const { ch, ids } = channel({ finishing: 'accepted' });
    expect((await dispatchParcel(parcel, { store, eta, channel: ch })).status).toBe('no_drivers_nearby');
    expect(ids()).toEqual([]);
  });
});
