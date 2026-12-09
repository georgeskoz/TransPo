import { gridDisk, latLngToCell } from 'h3-js';
import type { DriverState, DriverStateStore, LatLng } from './types';
import { haversineM } from './dispatch';

/** Online courier with room for one more parcel of `units`, not on a taxi ride and not mid-offer. */
export function hasParcelRoom(d: DriverState, units = 1): boolean {
  return d.can_deliver_parcel
    && (d.active_mode === 'parcel' || d.active_mode === 'both')
    && d.active_trip_type !== 'taxi'
    && d.capacity_units - d.load_units >= units;
}

/**
 * Couriers near a point who could take a parcel right now. Feeds demand-based delivery pricing.
 * k=4 rings of H3 res-8 cells is about 3.5 km around the pickup.
 */
export async function availableCouriers(store: DriverStateStore, at: LatLng, opts: { radius_m?: number; rings?: number; resolution?: number } = {}): Promise<number> {
  const radius = opts.radius_m ?? 3_500;
  const cells = gridDisk(latLngToCell(at.lat, at.lng, opts.resolution ?? 8), opts.rings ?? 4);
  const states = await store.getStates(await store.driversInCells(cells));
  let n = 0;
  for (const d of states) {
    if (hasParcelRoom(d) && haversineM(d, at) <= radius && !(await store.isLocked(d.driver_id))) n++;
  }
  return n;
}
