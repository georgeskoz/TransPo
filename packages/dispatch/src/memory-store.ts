import { latLngToCell } from 'h3-js';
import type { DriverState, DriverStateStore, EtaProvider, LatLng } from './types.js';
import { haversineM } from './dispatch.js';

/**
 * In-memory DriverStateStore for tests and local development. The Redis version keeps
 * the same contract: `h3:res8:{cell}` sets, `driver:state:{id}` hashes and
 * `dispatch:lock:{id}` keys with SET NX EX.
 */
export class MemoryDriverStore implements DriverStateStore {
  private states = new Map<string, DriverState>();
  private cells = new Map<string, Set<string>>();
  private locks = new Map<string, string>();

  constructor(private resolution = 8) {}

  upsert(d: DriverState) {
    const prev = this.states.get(d.driver_id);
    if (prev) this.cells.get(latLngToCell(prev.lat, prev.lng, this.resolution))?.delete(d.driver_id);
    const cell = latLngToCell(d.lat, d.lng, this.resolution);
    if (!this.cells.has(cell)) this.cells.set(cell, new Set());
    this.cells.get(cell)!.add(d.driver_id);
    this.states.set(d.driver_id, { ...d });
  }

  get(id: string) { return this.states.get(id); }
  lockedBy(id: string) { return this.locks.get(id); }

  async driversInCells(cells: string[]) {
    return cells.flatMap((c) => [...(this.cells.get(c) ?? [])]);
  }
  async getStates(ids: string[]) {
    return ids.map((id) => this.states.get(id)).filter((d): d is DriverState => !!d);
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
  async setActiveTrip(id: string, type: 'taxi' | 'parcel') {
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
