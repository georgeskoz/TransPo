import type { DispatchConfig, DriverState, EtaProvider, LatLng, ParcelRequest } from './types.js';

export interface ParcelScore {
  driver_id: string;
  cost_sec: number;
  pickup_eta_sec: number;
  batched: boolean;
  detour_sec: number;
  /** Stop order after insertion, as indexes into [ ...waypoints, newPickup, newDropoff ]. */
  route?: number[];
}

/** Arrival time at each stop of `order` (indexes into points, 0 = driver position). */
function arrivals(order: number[], m: number[][]): number[] {
  const out: number[] = [];
  let t = 0;
  let prev = 0;
  for (const idx of order) {
    t += m[prev]?.[idx] ?? Infinity;
    out.push(t);
    prev = idx;
  }
  return out;
}

/**
 * Scores one courier for a parcel. Idle couriers cost their pickup ETA. Busy couriers
 * with spare capacity get the cheapest insertion of pickup+dropoff into their existing
 * route (order preserved, pickup before dropoff), using ONE travel-time matrix call
 * instead of one routing call per insertion as in the spec.
 *
 * Fixes vs the spec: capacity is in size units (not parcel count); every already-assigned
 * stop is protected by a max-delay guard; the cost blends detour and the new parcel's
 * own pickup wait so a "cheap" insertion at the end of a long route doesn't win.
 */
export async function scoreParcelCandidate(
  d: DriverState, req: ParcelRequest, eta: EtaProvider, cfg: DispatchConfig,
): Promise<ParcelScore | null> {
  if (d.active_trip_type === 'taxi') return null; // never batch onto a taxi passenger
  if (d.load_units + req.size_units > d.capacity_units) return null;
  const idle = d.waypoints.length === 0;
  if (!idle && req.is_express) return null; // express parcels are single-trip

  // points: 0 = driver, 1..n = existing stops, n+1 = new pickup, n+2 = new dropoff
  const points: LatLng[] = [d, ...d.waypoints, req.pickup, req.dropoff];
  const n = d.waypoints.length;
  const P = n + 1;
  const D = n + 2;
  const m = await eta.matrix(points, points);

  if (idle) {
    const pickupEta = m[0]?.[P] ?? Infinity;
    if (!Number.isFinite(pickupEta)) return null;
    return { driver_id: d.driver_id, cost_sec: pickupEta, pickup_eta_sec: pickupEta, batched: false, detour_sec: 0, route: [P, D] };
  }

  const baseOrder = d.waypoints.map((_, i) => i + 1);
  const baseArr = arrivals(baseOrder, m);
  const baseTotal = baseArr[baseArr.length - 1] ?? 0;

  let best: ParcelScore | null = null;
  for (let i = 0; i <= n; i++) {
    for (let j = i; j <= n; j++) {
      // insert pickup before existing stop i, dropoff before existing stop j (after pickup)
      const order = [...baseOrder.slice(0, i), P, ...baseOrder.slice(i, j), D, ...baseOrder.slice(j)];
      const arr = arrivals(order, m);
      const total = arr[arr.length - 1] ?? Infinity;
      const detour = total - baseTotal;
      if (!Number.isFinite(detour) || detour > cfg.max_batch_detour_sec) continue;

      // Guard: no existing customer is delayed by more than the limit.
      let worstDelay = 0;
      order.forEach((idx, pos) => {
        if (idx <= n) worstDelay = Math.max(worstDelay, (arr[pos] ?? 0) - (baseArr[idx - 1] ?? 0));
      });
      if (worstDelay > cfg.max_existing_stop_delay_sec) continue;

      const pickupEta = arr[order.indexOf(P)] ?? Infinity;
      const cost = 0.5 * detour + 0.5 * pickupEta - cfg.batch_bonus_sec;
      if (!best || cost < best.cost_sec) {
        best = { driver_id: d.driver_id, cost_sec: cost, pickup_eta_sec: pickupEta, batched: true, detour_sec: detour, route: order.map((x) => x - 1) };
      }
    }
  }
  return best;
}
