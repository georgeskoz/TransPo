import { describe, expect, it } from 'vitest';
import {
  MemoryDriverStore, StraightLineEta, checkDriverCancel, delayLevel, dispatchTaxi, driverCancelOutcome, fitsParty, isEligible,
  noShowAllowedAt, pickupRules, pickupRulesErrors, seatsNeeded, type DriverState, type OfferChannel,
} from '../src/index';

const AT = { lat: 45.43, lng: -75.71 };
const driver = (id: string, over: Partial<DriverState> = {}): DriverState => ({
  driver_id: id, ...AT, can_drive_taxi: true, can_deliver_parcel: true, active_mode: 'taxi', permits: ['CA-QC:taxi'],
  active_trip_type: 'none', load_units: 0, capacity_units: 6, waypoints: [], acceptance_rate: 0.9, ...over,
});
const req = { trip_id: 't', service_type: 'taxi' as const, pickup: AT, required_permits: ['CA-QC:taxi'] };

describe('pickup rules', () => {
  it('falls back to 12 / 15 / 5 minutes and keeps the second level after the first', () => {
    expect(pickupRules(null)).toEqual({ delay_warn_min: 12, delay_alert_min: 15, no_show_wait_min: 5 });
    expect(pickupRules({ delay_warn_min: 20, delay_alert_min: 10, no_show_wait_min: 99 })).toEqual({ delay_warn_min: 20, delay_alert_min: 20, no_show_wait_min: 5 });
    expect(pickupRulesErrors({ delay_warn_min: 15, delay_alert_min: 12, no_show_wait_min: 5 })).toEqual(['delay_order']);
    expect(pickupRulesErrors({ delay_warn_min: 2, delay_alert_min: 12, no_show_wait_min: 0 })).toEqual(['delay_range', 'no_show_range']);
  });

  it('flags a driver late at 12 minutes and very late at 15', () => {
    const r = pickupRules(null);
    const start = new Date('2026-12-15T10:00:00Z');
    const at = (min: number) => new Date(start.getTime() + min * 60_000);
    expect(delayLevel(start, at(11.9), r)).toBe(0);
    expect(delayLevel(start, at(12), r)).toBe(1);
    expect(delayLevel(start, at(15), r)).toBe(2);
    expect(delayLevel(null, at(60), r)).toBe(0); // chained ride: clock not started
  });

  it('allows a no-show only after the wait, and on-site reasons only once arrived', () => {
    const arrived = new Date('2026-12-15T10:00:00Z');
    const ready = noShowAllowedAt(arrived, pickupRules(null));
    expect(ready.toISOString()).toBe('2026-12-15T10:05:00.000Z');
    expect(checkDriverCancel('arrived', 'rider_no_show', undefined, ready, new Date('2026-12-15T10:04:59Z'))).toBe('no_show_too_early');
    expect(checkDriverCancel('arrived', 'rider_no_show', undefined, ready, new Date('2026-12-15T10:05:00Z'))).toBeNull();
    expect(checkDriverCancel('matched', 'too_many_passengers', undefined)).toBe('only_on_site');
    expect(checkDriverCancel('matched', 'items_dont_fit', undefined)).toBe('only_on_site');
    // Immediate: no wait, even right after arriving.
    expect(checkDriverCancel('arrived', 'too_many_passengers', undefined, ready, arrived)).toBeNull();
    expect(checkDriverCancel('arrived', 'items_dont_fit', '3 grosses valises', ready, arrived)).toBeNull();
    expect(driverCancelOutcome('too_many_passengers')).toBe('cancelled');
    expect(driverCancelOutcome('items_dont_fit')).toBe('cancelled');
  });

  it('offers a party of 5+ only to vehicles with enough seats', async () => {
    expect(seatsNeeded(undefined)).toBeNull();
    expect(seatsNeeded(4)).toBeNull();
    expect(seatsNeeded(6)).toBe(6);
    expect(fitsParty(null, 5)).toBe(false);
    expect(fitsParty(7, 6)).toBe(true);
    expect(isEligible(driver('car'), { ...req, min_seats: 6 })).toBe(false);
    expect(isEligible(driver('van', { passenger_seats: 6 }), { ...req, min_seats: 6 })).toBe(true);
    expect(isEligible(driver('car'), req)).toBe(true);

    const store = new MemoryDriverStore();
    store.upsert(driver('car'));
    store.upsert(driver('van', { passenger_seats: 7, lat: AT.lat + 0.01 }));
    const log: string[] = [];
    const channel: OfferChannel = { async offer(id) { log.push(id); return 'accepted'; } };
    const out = await dispatchTaxi({ ...req, min_seats: 6 }, { store, eta: new StraightLineEta(30), channel });
    expect(out).toMatchObject({ status: 'matched', driver_id: 'van' });
    expect(log).toEqual(['van']); // the closer car was never offered it
  });
});
