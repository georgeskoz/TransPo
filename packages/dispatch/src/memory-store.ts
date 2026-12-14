import { latLngToCell } from 'h3-js';
import type { DriverState, DriverStateStore, EtaProvider, LatLng } from './types';
import { chainDropoff, haversineM } from './dispatch';

/**
 * In-memory DriverStateStore for tests and local development. The Redis version keeps
 * the same contract: `h3:res8:{cell}` sets, `driver:state:{id}` hashes and
 * `dispatch:lock:{id}` keys with SET NX EX.
 */
export class MemoryDriverStore implements DriverStateStore {
  private states = new Map<string, DriverState>();
  private cells = new Map<string, Set<string>>();
  private locks = new Map<string, string>();
  private seen = new Map<string, number>();

  /**
   * @param staleAfterMs drivers whose last update is older than this are skipped by matching
   *   (the Redis version gets the same effect from the hash TTL). 0 disables it.
   */
  constructor(private resolution = 8, private staleAfterMs = 0, private now: () => number = Date.now) {}

  upsert(d: DriverState) {
    const prev = this.states.get(d.driver_id);
    if (prev) this.cells.get(latLngToCell(prev.lat, prev.lng, this.resolution))?.delete(d.driver_id);
    const cell = latLngToCell(d.lat, d.lng, this.resolution);
    if (!this.cells.has(cell)) this.cells.set(cell, new Set());
    this.cells.get(cell)!.add(d.driver_id);
    this.states.set(d.driver_id, { ...d });
    this.seen.set(d.driver_id, this.now());
  }

  /** Merge fields into a known driver (moving them to a new cell if the position changed). */
  patch(id: string, fields: Partial<Omit<DriverState, 'driver_id'>>): DriverState | undefined {
    const prev = this.states.get(id);
    if (!prev) return undefined;
    this.upsert({ ...prev, ...fields });
    return this.states.get(id);
  }

  /** Forget a driver entirely (went offline or disconnected with no trip). */
  remove(id: string) {
    const prev = this.states.get(id);
    if (prev) this.cells.get(latLngToCell(prev.lat, prev.lng, this.resolution))?.delete(id);
    this.states.delete(id);
    this.seen.delete(id);
  }

  get(id: string) { return this.states.get(id); }
  lockedBy(id: string) { return this.locks.get(id); }

  private fresh(id: string) {
    return !this.staleAfterMs || this.now() - (this.seen.get(id) ?? 0) <= this.staleAfterMs;
  }

  async driversInCells(cells: string[]) {
    return cells.flatMap((c) => [...(this.cells.get(c) ?? [])]).filter((id) => this.fresh(id));
  }
  async getStates(ids: string[]) {
    return ids.map((id) => this.states.get(id)).filter((d): d is DriverState => !!d);
  }
  /** Drivers with a taxi passenger aboard whose drop-off is in one of these cells (scan; fine for tests). */
  async driversEndingInCells(cells: string[]) {
    const want = new Set(cells);
    return [...this.states.values()]
      .filter((d) => {
        const drop = chainDropoff(d);
        return drop && this.fresh(d.driver_id) && want.has(latLngToCell(drop.lat, drop.lng, this.resolution));
      })
      .map((d) => d.driver_id);
  }
  async chainableDrivers() {
    return [...this.states.values()].filter((d) => chainDropoff(d) && this.fresh(d.driver_id)).map((d) => d.driver_id);
  }
  async isLocked(id: string) { return this.locks.has(id); }
  async tryLock(id: string, tripId: string) {
    if (this.locks.has(id)) return false;
    this.locks.set(id, tripId);
    return true;
  }
  async unlock(id: string, tripId: string) {
    if (this.locks.get(id) === tripId) this.locks.delete(id);
  }
  async setActiveTrip(id: string, type: 'none' | 'taxi' | 'parcel') {
    const s = this.states.get(id);
    if (s) s.active_trip_type = type;
  }
}

/** Straight-line ETA at a fixed speed, with optional "walls" (e.g. a river without a bridge). */
export class StraightLineEta implements EtaProvider {
  constructor(private speedKmh = 30, private penalty?: (a: LatLng, b: LatLng) => number) {}
  async matrix(origins: LatLng[], destinations: LatLng[]) {
    return origins.map((o) =>
      destinations.map((d) => (haversineM(o, d) / 1000 / this.speedKmh) * 3600 + (this.penalty?.(o, d) ?? 0)),
    );
  }
}
