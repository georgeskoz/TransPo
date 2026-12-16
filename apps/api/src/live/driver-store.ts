import { latLngToCell } from 'h3-js';
import { chainDropoff, type DriverState, type DriverStateStore } from '@transpo/dispatch';
import type { LiveKV } from './kv';

type Pos = { lat: number; lng: number; cell: string; seen: number };
type Load = Pick<DriverState, 'active_trip_type' | 'load_units' | 'waypoints'>;
type Profile = Omit<DriverState, 'lat' | 'lng' | keyof Load>;

const LOAD_KEYS = ['active_trip_type', 'load_units', 'waypoints'] as const;
const EMPTY_LOAD: Load = { active_trip_type: 'none', load_units: 0, waypoints: [] };
/** Forgotten drivers (crashed instance, app killed without a trip) drop out of Redis after this. */
const STATE_TTL_MS = 6 * 3600_000;

/**
 * Live driver positions for matching, in a LiveKV (Redis across instances):
 *   {prefix}d:{id}      hash: pos, prof, load (JSON each, written separately so a GPS fix on one
 *                       instance never overwrites a load change made by another)
 *   {prefix}cell:{h3}   set of driver ids in that H3 cell
 *   {prefix}end:{h3}    set of drivers with a taxi passenger aboard whose drop-off is in that
 *                       cell (trip chaining); the hash keeps the cell in field `end`
 *   {prefix}chainable   all of those drivers (chaining with no distance limit)
 *   {prefix}lock:{id}   offer lock, SET NX PX, released by compare-and-delete
 */
export class KvDriverStore implements DriverStateStore {
  constructor(private kv: LiveKV, private prefix: string, private resolution = 8, private staleAfterMs = 60_000, private now: () => number = Date.now) {}

  private k(id: string) { return `${this.prefix}d:${id}`; }
  private cellKey(c: string) { return `${this.prefix}cell:${c}`; }
  private endKey(c: string) { return `${this.prefix}end:${c}`; }
  private get chainKey() { return `${this.prefix}chainable`; }

  /** Keep the drop-off index in step with the driver's load. */
  private async writeEnd(id: string, load: Load, prevEnd?: string) {
    const drop = chainDropoff({ ...load } as DriverState);
    const cell = drop ? latLngToCell(drop.lat, drop.lng, this.resolution) : '';
    if (prevEnd && prevEnd !== cell) await this.kv.srem(this.endKey(prevEnd), id);
    if (cell) { await this.kv.sadd(this.endKey(cell), id); await this.kv.sadd(this.chainKey, id); } else if (prevEnd) await this.kv.srem(this.chainKey, id);
    if ((prevEnd ?? '') !== cell) await this.kv.hset(this.k(id), { end: cell });
  }

  private parse(h: Record<string, string>, id: string): (DriverState & { seen: number }) | undefined {
    if (!h.pos || !h.prof) return undefined;
    const pos = JSON.parse(h.pos) as Pos;
    const prof = JSON.parse(h.prof) as Profile;
    const load = h.load ? (JSON.parse(h.load) as Load) : EMPTY_LOAD;
    return { ...prof, ...load, driver_id: id, lat: pos.lat, lng: pos.lng, seen: pos.seen };
  }

  async get(id: string): Promise<DriverState | undefined> {
    const s = this.parse(await this.kv.hgetall(this.k(id)), id);
    if (!s) return undefined;
    const { seen: _seen, ...state } = s;
    return state;
  }

  /** Put a driver on the map (or move them). */
  async upsert(d: DriverState) {
    const prev = await this.kv.hgetall(this.k(d.driver_id));
    const { lat, lng, driver_id, active_trip_type, load_units, waypoints, ...prof } = d;
    await this.writePos(driver_id, lat, lng, prev.pos);
    await this.kv.hset(this.k(driver_id), {
      prof: JSON.stringify({ ...prof, driver_id }),
      load: JSON.stringify({ active_trip_type, load_units, waypoints }),
    });
    await this.writeEnd(driver_id, { active_trip_type, load_units, waypoints }, prev.end || undefined);
    await this.kv.pexpire(this.k(driver_id), STATE_TTL_MS);
  }

  private async writePos(id: string, lat: number, lng: number, prevPos?: string) {
    const cell = latLngToCell(lat, lng, this.resolution);
    const old = prevPos ? (JSON.parse(prevPos) as Pos).cell : null;
    if (old && old !== cell) await this.kv.srem(this.cellKey(old), id);
    await this.kv.sadd(this.cellKey(cell), id);
    await this.kv.hset(this.k(id), { pos: JSON.stringify({ lat, lng, cell, seen: this.now() } satisfies Pos) });
  }

  /** Merge fields into a driver already on the map. Returns the new state, or undefined if they are not on it. */
  async patch(id: string, fields: Partial<Omit<DriverState, 'driver_id'>>): Promise<DriverState | undefined> {
    const h = await this.kv.hgetall(this.k(id));
    if (!h.pos || !h.prof) return undefined;
    const { lat, lng, ...rest } = fields;
    if (lat != null && lng != null) await this.writePos(id, lat, lng, h.pos);
    const write: Record<string, string> = {};
    const load: Partial<Load> = {};
    const prof: Partial<Profile> = {};
    for (const [key, v] of Object.entries(rest)) {
      if ((LOAD_KEYS as readonly string[]).includes(key)) (load as Record<string, unknown>)[key] = v;
      else (prof as Record<string, unknown>)[key] = v;
    }
    const nextLoad: Load | null = Object.keys(load).length ? { ...(h.load ? JSON.parse(h.load) : EMPTY_LOAD), ...load } : null;
    if (nextLoad) write.load = JSON.stringify(nextLoad);
    if (Object.keys(prof).length) write.prof = JSON.stringify({ ...JSON.parse(h.prof), ...prof });
    await this.kv.hset(this.k(id), write);
    if (nextLoad) await this.writeEnd(id, nextLoad, h.end || undefined);
    await this.kv.pexpire(this.k(id), STATE_TTL_MS);
    return this.get(id);
  }

  /**
   * The driver's app is still there (socket ping) but the phone hasn't moved, so no new GPS fix:
   * keep the last position fresh. A parked taxi waiting for rides must stay matchable.
   * Returns false when the driver is not on the map (no fix yet).
   */
  async touch(id: string): Promise<boolean> {
    const h = await this.kv.hgetall(this.k(id));
    if (!h.pos) return false;
    const pos = JSON.parse(h.pos) as Pos;
    await this.kv.hset(this.k(id), { pos: JSON.stringify({ ...pos, seen: this.now() } satisfies Pos) });
    await this.kv.pexpire(this.k(id), STATE_TTL_MS);
    return true;
  }

  /** When the last GPS fix (or keep-alive) arrived, or null when the driver is not on the map. */
  async seenAt(id: string): Promise<number | null> {
    const h = await this.kv.hgetall(this.k(id));
    return h.pos ? (JSON.parse(h.pos) as Pos).seen : null;
  }

  /** How long a driver stays matchable without a fix or keep-alive. */
  get staleAfter() { return this.staleAfterMs; }

  /** Take a driver off the map (offline, or disconnected with no trip). */
  async remove(id: string) {
    const h = await this.kv.hgetall(this.k(id));
    if (h.pos) await this.kv.srem(this.cellKey((JSON.parse(h.pos) as Pos).cell), id);
    if (h.end) { await this.kv.srem(this.endKey(h.end), id); await this.kv.srem(this.chainKey, id); }
    await this.kv.del(this.k(id));
  }

  async lockedBy(id: string) { return this.kv.get(`${this.prefix}lock:${id}`); }

  // ---------------------------------------------------------------- DriverStateStore
  async driversInCells(cells: string[]) {
    const ids = await this.kv.sunion(cells.map((c) => this.cellKey(c)));
    if (!ids.length) return [];
    const hashes = await this.kv.hgetallMany(ids.map((id) => this.k(id)));
    const now = this.now();
    const out: string[] = [];
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i]!;
      const raw = hashes[i]!.pos;
      const pos = raw ? (JSON.parse(raw) as Pos) : null;
      // Expired hash, or moved to another cell after we read the set: tidy up the index.
      if (!pos) { for (const c of cells) await this.kv.srem(this.cellKey(c), id); continue; }
      if (!cells.includes(pos.cell)) continue;
      if (this.staleAfterMs && now - pos.seen > this.staleAfterMs) continue;
      out.push(id);
    }
    return out;
  }

  /** Trip chaining: drivers whose current taxi drop-off is in one of these cells (fresh GPS only). */
  async driversEndingInCells(cells: string[]) {
    const ids = await this.kv.sunion(cells.map((c) => this.endKey(c)));
    if (!ids.length) return [];
    const hashes = await this.kv.hgetallMany(ids.map((id) => this.k(id)));
    const now = this.now();
    const out: string[] = [];
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i]!;
      const h = hashes[i]!;
      // Expired hash or trip finished since: tidy up the index.
      if (!h.pos || !h.end || !cells.includes(h.end)) { if (!h.pos) for (const c of cells) await this.kv.srem(this.endKey(c), id); continue; }
      if (this.staleAfterMs && now - (JSON.parse(h.pos) as Pos).seen > this.staleAfterMs) continue;
      out.push(id);
    }
    return out;
  }

  /** Trip chaining with no distance limit: every driver with a taxi passenger aboard (fresh GPS only). */
  async chainableDrivers() {
    const ids = await this.kv.sunion([this.chainKey]);
    if (!ids.length) return [];
    const hashes = await this.kv.hgetallMany(ids.map((id) => this.k(id)));
    const now = this.now();
    const out: string[] = [];
    for (let i = 0; i < ids.length; i++) {
      const h = hashes[i]!;
      if (!h.pos || !h.end) { await this.kv.srem(this.chainKey, ids[i]!); continue; }
      if (this.staleAfterMs && now - (JSON.parse(h.pos) as Pos).seen > this.staleAfterMs) continue;
      out.push(ids[i]!);
    }
    return out;
  }

  async getStates(ids: string[]) {
    const hashes = await this.kv.hgetallMany(ids.map((id) => this.k(id)));
    return hashes.flatMap((h, i) => {
      const s = this.parse(h, ids[i]!);
      if (!s) return [];
      const { seen: _seen, ...state } = s;
      return [state as DriverState];
    });
  }

  /** Position, load and when the last GPS fix arrived, for the staff live map. Drivers not in Redis are left out. */
  async snapshot(ids: string[]): Promise<(DriverState & { seen: number })[]> {
    if (!ids.length) return [];
    const hashes = await this.kv.hgetallMany(ids.map((id) => this.k(id)));
    return hashes.flatMap((h, i) => { const s = this.parse(h, ids[i]!); return s ? [s] : []; });
  }

  async isLocked(id: string) { return (await this.kv.get(`${this.prefix}lock:${id}`)) != null; }
  async tryLock(id: string, tripId: string, ttlSec: number) {
    return this.kv.set(`${this.prefix}lock:${id}`, tripId, { nx: true, px: ttlSec * 1000 });
  }
  async unlock(id: string, tripId: string) { await this.kv.delIfEquals(`${this.prefix}lock:${id}`, tripId); }
  async setActiveTrip(id: string, type: 'none' | 'taxi' | 'parcel') { await this.patch(id, { active_trip_type: type }); }
}
