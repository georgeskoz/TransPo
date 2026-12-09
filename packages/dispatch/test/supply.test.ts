import { describe, expect, it } from 'vitest';
import { MemoryDriverStore, availableCouriers, hasParcelRoom, type DriverState, type LatLng } from '../src/index';

const RIDEAU_CENTRE = { lat: 45.4255, lng: -75.6925 };
const MUSEUM_OF_HISTORY = { lat: 45.43, lng: -75.7092 }; // across the river, ~1.4 km
const KANATA = { lat: 45.3088, lng: -75.8987 }; // ~20 km away

function courier(id: string, at: LatLng, over: Partial<DriverState> = {}): DriverState {
  return {
    driver_id: id, ...at, can_drive_taxi: false, can_deliver_parcel: true, active_mode: 'parcel', permits: [],
    active_trip_type: 'none', load_units: 0, capacity_units: 6, waypoints: [], acceptance_rate: 0.9, ...over,
  };
}

describe('available couriers for demand pricing', () => {
  it('counts nearby couriers with room on either side of the river', async () => {
    const store = new MemoryDriverStore();
    store.upsert(courier('near', RIDEAU_CENTRE));
    store.upsert(courier('qc-side', MUSEUM_OF_HISTORY));
    store.upsert(courier('far', KANATA));
    store.upsert(courier('offline', RIDEAU_CENTRE, { active_mode: 'offline' }));
    store.upsert(courier('taxi-only', RIDEAU_CENTRE, { active_mode: 'taxi' }));
    store.upsert(courier('on-a-ride', RIDEAU_CENTRE, { active_mode: 'both', active_trip_type: 'taxi' }));
    store.upsert(courier('full', RIDEAU_CENTRE, { load_units: 6 }));
    store.upsert(courier('being-offered', RIDEAU_CENTRE));
    await store.tryLock('being-offered', 'trip-x');
    expect(await availableCouriers(store, RIDEAU_CENTRE)).toBe(2);
  });

  it('needs room for the parcel size', () => {
    expect(hasParcelRoom(courier('bike', RIDEAU_CENTRE, { capacity_units: 2, load_units: 1 }), 1)).toBe(true);
    expect(hasParcelRoom(courier('bike', RIDEAU_CENTRE, { capacity_units: 2, load_units: 1 }), 2)).toBe(false);
  });
});
