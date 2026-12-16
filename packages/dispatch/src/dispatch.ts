import { gridDisk, gridRingUnsafe, latLngToCell } from 'h3-js';
import type {
  DispatchConfig, DispatchRequest, DriverState, DriverStateStore, EtaProvider, LatLng, OfferChannel, ParcelRequest,
} from './types';
import { DEFAULT_CONFIG } from './types';
import { scoreParcelCandidate } from './batching';
import { fitsParty } from './pickup-rules';

export function hasPermits(d: DriverState, required: string[]): boolean {
  const held = new Set(d.permits);
  return required.every((p) => held.has(p));
}

/** True when the driver holds the primary permits for this pickup (a "local" driver). */
export function isLocal(d: DriverState, req: DispatchRequest): boolean {
  return hasPermits(d, req.required_permits);
}

export function isEligible(d: DriverState, req: DispatchRequest): boolean {
  const permitted = isLocal(d, req) || (req.alternative_permits ?? []).some((set) => hasPermits(d, set));
  if (!permitted) return false;
  if (req.service_type === 'taxi') {
    return d.can_drive_taxi && fitsParty(d.passenger_seats, req.min_seats) && (d.active_mode === 'taxi' || d.active_mode === 'both') && d.active_trip_type === 'none';
  }
  // Parcel: delivery-only and dual drivers; never while carrying a taxi passenger.
  return d.can_deliver_parcel && (d.active_mode === 'parcel' || d.active_mode === 'both') && d.active_trip_type !== 'taxi';
}

/** The drop-off a chainable driver is heading to: one taxi passenger aboard, nothing queued after. */
export function chainDropoff(d: DriverState): LatLng | null {
  if (d.active_trip_type !== 'taxi' || d.waypoints.length !== 1) return null;
  const w = d.waypoints[0]!;
  return w.kind === 'dropoff' ? { lat: w.lat, lng: w.lng } : null;
}

/**
 * Trip chaining: a taxi driver with a passenger aboard whose drop-off is within the chaining radius
 * of this pickup, with the same permit and mode rules as a free driver. Taxi requests only.
 */
export function isChainable(d: DriverState, req: DispatchRequest, cfg: DispatchConfig = DEFAULT_CONFIG): boolean {
  if (!cfg.chain_enabled || req.service_type !== 'taxi') return false;
  const drop = chainDropoff(d);
  if (!drop || (cfg.chain_radius_m != null && haversineM(drop, req.pickup) > cfg.chain_radius_m)) return false;
  if (!d.can_drive_taxi || (d.active_mode !== 'taxi' && d.active_mode !== 'both')) return false;
  if (!fitsParty(d.passenger_seats, req.min_seats)) return false;
  return isLocal(d, req) || (req.alternative_permits ?? []).some((set) => hasPermits(d, set));
}

/** H3 cells at exactly ring distance k (falls back to a disk difference near pentagons). */
function ringCells(origin: string, k: number): string[] {
  if (k === 0) return [origin];
  try {
    return gridRingUnsafe(origin, k);
  } catch {
    const inner = new Set(gridDisk(origin, k - 1));
    return gridDisk(origin, k).filter((c) => !inner.has(c));
  }
}

/**
 * Expanding-ring scan: no fixed zones, stop once enough eligible drivers are found. For taxis,
 * drivers finishing a ride near the pickup (trip chaining) are added from the drop-off index,
 * wherever they are now.
 */
export async function findCandidates(
  req: DispatchRequest, store: DriverStateStore, cfg: DispatchConfig = DEFAULT_CONFIG,
): Promise<DriverState[]> {
  const origin = latLngToCell(req.pickup.lat, req.pickup.lng, cfg.h3_resolution);
  const found = new Map<string, DriverState>();
  const seen = new Set<string>();
  const consider = async (ids: string[]) => {
    const fresh = ids.filter((id) => !seen.has(id));
    fresh.forEach((id) => seen.add(id));
    if (!fresh.length) return;
    for (const d of await store.getStates(fresh)) {
      if (!isEligible(d, req) && !isChainable(d, req, cfg)) continue;
      if (await store.isLocked(d.driver_id)) continue;
      found.set(d.driver_id, d);
    }
  };
  for (let k = 0; k <= cfg.max_ring_k; k++) {
    await consider(await store.driversInCells(ringCells(origin, k)));
    if (found.size >= cfg.top_n_for_matrix) break;
  }
  if (cfg.chain_enabled && req.service_type === 'taxi') {
    if (cfg.chain_radius_m == null) {
      if (store.chainableDrivers) await consider(await store.chainableDrivers());
    } else if (store.driversEndingInCells) {
      // Neighbouring res-8 cell centres are ~0.8 km apart: this disk covers the radius, isChainable trims it.
      const k = Math.min(10, Math.ceil(cfg.chain_radius_m / 700));
      await consider(await store.driversEndingInCells(gridDisk(origin, k)));
    }
  }
  return [...found.values()];
}

export interface Ranked { driver: DriverState; eta_sec: number; score: number; batched: boolean; chained?: boolean }

/**
 * Rank taxi candidates by real road ETA to the pickup, small acceptance-rate tie-breaker. Free
 * drivers: one matrix call. Chained drivers (passenger aboard): time to their drop-off, plus the
 * drop-off itself, plus drop-off to this pickup; skipped while still too far from their drop-off.
 * Both kinds compete on the same score, so the soonest car at the pickup gets the first offer.
 */
export async function rankTaxiCandidates(
  req: DispatchRequest, candidates: DriverState[], eta: EtaProvider, cfg: DispatchConfig = DEFAULT_CONFIG,
): Promise<Ranked[]> {
  const via = (d: DriverState) => {
    const drop = isEligible(d, req) ? null : chainDropoff(d);
    return drop ? haversineM(d, drop) + haversineM(drop, req.pickup) : haversineM(d, req.pickup);
  };
  // Pre-sort by straight-line distance so the matrix budget goes to the nearest drivers.
  const pool = [...candidates].sort((a, b) => via(a) - via(b)).slice(0, cfg.top_n_for_matrix);
  if (pool.length === 0) return [];
  const free = pool.filter((d) => isEligible(d, req));
  const chained = pool.filter((d) => !isEligible(d, req));
  const out: Ranked[] = [];
  const score = (driver: DriverState, e: number) =>
    e + (isLocal(driver, req) ? 0 : cfg.alternative_permit_penalty_sec) - driver.acceptance_rate * cfg.acceptance_weight_sec;
  if (free.length) {
    const m = await eta.matrix(free, [req.pickup]);
    free.forEach((driver, i) => {
      const e = m[i]?.[0] ?? Infinity;
      out.push({ driver, eta_sec: e, score: score(driver, e), batched: false });
    });
  }
  for (const driver of chained) {
    const drop = chainDropoff(driver)!;
    // [driver -> drop-off, drop-off -> pickup] in one call.
    const m = await eta.matrix([driver, drop], [drop, req.pickup]);
    const toDrop = m[0]?.[0] ?? Infinity;
    if (!Number.isFinite(toDrop) || (cfg.chain_max_remaining_sec != null && toDrop > cfg.chain_max_remaining_sec)) continue;
    const e = toDrop + cfg.chain_dropoff_sec + (m[1]?.[1] ?? Infinity);
    out.push({ driver, eta_sec: e, score: score(driver, e), batched: false, chained: true });
  }
  return out.filter((r) => Number.isFinite(r.eta_sec)).sort((a, b) => a.score - b.score);
}

export type DispatchOutcome =
  | { status: 'matched'; driver_id: string; eta_sec: number; batched: boolean; chained?: boolean; fleet_wide?: boolean }
  | { status: 'no_drivers_nearby' }
  | { status: 'unfulfilled_retry'; offered: string[] };

/**
 * Sequential timed offers. The lock is taken before each offer (NX), released on
 * decline/timeout, and kept on acceptance until the trip service converts it.
 * Production note: run this as a per-trip state machine on a job queue rather than
 * holding a request open; the interfaces here make that a drop-in change.
 */
export async function offerSequentially(
  req: DispatchRequest, ranked: Ranked[], store: DriverStateStore, channel: OfferChannel, cfg: DispatchConfig = DEFAULT_CONFIG,
): Promise<DispatchOutcome> {
  if (ranked.length === 0) return { status: 'no_drivers_nearby' };
  const offered: string[] = [];
  for (const r of ranked.slice(0, cfg.max_offers)) {
    const id = r.driver.driver_id;
    if (!(await store.tryLock(id, req.trip_id, cfg.offer_timeout_sec + 3))) continue;
    offered.push(id);
    const result = await channel.offer(id, { trip_id: req.trip_id, eta_sec: r.eta_sec, batched: r.batched, ...(r.chained ? { chained: true } : {}) }, cfg.offer_timeout_sec);
    if (result === 'accepted') {
      await store.setActiveTrip(id, req.service_type);
      return { status: 'matched', driver_id: id, eta_sec: r.eta_sec, batched: r.batched, ...(r.chained ? { chained: true } : {}) };
    }
    await store.unlock(id, req.trip_id);
  }
  return { status: 'unfulfilled_retry', offered };
}

export async function dispatchTaxi(
  req: DispatchRequest, deps: { store: DriverStateStore; eta: EtaProvider; channel: OfferChannel }, cfg: DispatchConfig = DEFAULT_CONFIG,
): Promise<DispatchOutcome> {
  const candidates = await findCandidates(req, deps.store, cfg);
  const ranked = await rankTaxiCandidates(req, candidates, deps.eta, cfg);
  return offerSequentially(req, ranked, deps.store, deps.channel, cfg);
}

export async function dispatchParcel(
  req: ParcelRequest, deps: { store: DriverStateStore; eta: EtaProvider; channel: OfferChannel }, cfg: DispatchConfig = DEFAULT_CONFIG,
): Promise<DispatchOutcome> {
  const candidates = (await findCandidates(req, deps.store, cfg))
    .sort((a, b) => haversineM(a, req.pickup) - haversineM(b, req.pickup))
    .slice(0, cfg.top_n_for_matrix);
  const scored: Ranked[] = [];
  for (const d of candidates) {
    const s = await scoreParcelCandidate(d, req, deps.eta, cfg);
    if (s) scored.push({ driver: d, eta_sec: s.pickup_eta_sec, score: s.cost_sec, batched: s.batched });
  }
  scored.sort((a, b) => a.score - b.score);
  return offerSequentially(req, scored, deps.store, deps.channel, cfg);
}

export function haversineM(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6_371_000;
  const toRad = (x: number) => (x * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/**
 * Fleet-wide offer (nobody free within the search radius: night, far pickup): the ride goes to every
 * eligible driver at once, whatever the distance; the first to accept gets it and the offer is taken
 * back from the others. `drivers` are already filtered (eligible, fresh GPS, not tried this trip).
 * Locked drivers (answering another offer) are skipped.
 */
export async function offerFleetWide(
  req: DispatchRequest, drivers: DriverState[], deps: { store: DriverStateStore; eta: EtaProvider; channel: OfferChannel }, cfg: DispatchConfig = DEFAULT_CONFIG,
): Promise<DispatchOutcome> {
  const pool = drivers.filter((d) => isEligible(d, req)).sort((a, b) => haversineM(a, req.pickup) - haversineM(b, req.pickup)).slice(0, cfg.fleet_broadcast_max);
  if (!pool.length) return { status: 'no_drivers_nearby' };
  let etas: number[];
  try { etas = (await deps.eta.matrix(pool, [req.pickup])).map((r) => r[0] ?? Infinity); } catch { etas = pool.map(() => Infinity); }
  const locked: { d: DriverState; eta: number }[] = [];
  for (let i = 0; i < pool.length; i++) {
    const d = pool[i]!;
    if (await deps.store.tryLock(d.driver_id, req.trip_id, cfg.offer_timeout_sec + 3)) {
      const e = etas[i]!;
      locked.push({ d, eta: Number.isFinite(e) ? e : Math.round((haversineM(d, req.pickup) * 1.3) / 1000 / 30 * 3600) });
    }
  }
  if (!locked.length) return { status: 'no_drivers_nearby' };
  const offered = locked.map((x) => x.d.driver_id);
  return new Promise<DispatchOutcome>((resolve) => {
    let winner: string | undefined;
    let left = locked.length;
    for (const { d, eta } of locked) {
      const id = d.driver_id;
      void deps.channel.offer(id, { trip_id: req.trip_id, eta_sec: eta, batched: false }, cfg.offer_timeout_sec, { concurrent: true })
        .catch(() => 'declined' as const)
        .then(async (r) => {
          if (r === 'accepted' && !winner) {
            winner = id;
            await deps.channel.withdrawOthers?.(req.trip_id, id);
            await deps.store.setActiveTrip(id, req.service_type);
            resolve({ status: 'matched', driver_id: id, eta_sec: eta, batched: false, fleet_wide: true });
          } else {
            if (r === 'accepted') await deps.channel.taken?.(id, req.trip_id); // a moment too late
            await deps.store.unlock(id, req.trip_id);
          }
          if (--left === 0 && !winner) resolve({ status: 'unfulfilled_retry', offered });
        });
    }
  });
}
