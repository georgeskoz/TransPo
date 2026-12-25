import type { TextSender } from '../parcels';
import { randomUUID } from 'node:crypto';
import type { WebSocket } from 'ws';
import {
  OfferBroker, StraightLineEta, haversineM, planRun,
  type DriverState, type EtaProvider, type OfferChannel, type Stop,
} from '@transpo/dispatch';
import { SIZE_UNITS } from '@transpo/pricing';
import type { LiveTrip, RouteStop, ServerMessage } from './protocol';
import type { Notifier } from '../push';
import { MemoryKV, type LiveKV } from './kv';
import { KvDriverStore } from './driver-store';

/** Driver fields that come from the database (everything but position and live trip load). */
export type DriverProfileState = Pick<DriverState,
  'driver_id' | 'can_drive_taxi' | 'can_deliver_parcel' | 'active_mode' | 'permits' | 'capacity_units' | 'acceptance_rate' | 'passenger_seats'>;

export { SIZE_UNITS };
export const VEHICLE_CAPACITY: Record<string, number> = { car: 6, suv_van: 10, ebike_scooter: 2, bicycle: 2 };

export interface ActiveTrip { trip_id: string; customer_id: string; service_type: 'taxi' | 'parcel'; units: number; pickup: Stop; dropoff: Stop; picked_up: boolean; attached_at: number;
  /** Parcels: at the pickup's door; express. Both decide what comes first on the run. */
  arrived?: boolean; express?: boolean }

/** Every live key starts with this, so Redis can be shared with other uses. */
export const LIVE_PREFIX = 'tp:live:';
const HEARTBEAT_MS = 10_000;
const INSTANCE_TTL_MS = 30_000;
const DAY_MS = 24 * 3600_000;

type LiveOffer = { driver_id: string; trip_id: string; eta_sec: number; batched?: boolean; chained?: boolean; expires_at: number; timeout_sec: number };

/** Messages between API instances (Redis pub/sub; in-process with MemoryKV). */
type BusMsg =
  | { op: 'to'; from: string; role: 'driver' | 'rider'; id: string; msg: ServerMessage }
  | { op: 'respond'; from: string; driver_id: string; trip_id: string; accept: boolean }
  | { op: 'gone'; from: string; driver_id: string }
  | { op: 'cancel'; from: string; trip_id: string }
  | { op: 'free'; from: string; driver_id: string; trip_id: string }
  | { op: 'disconnect'; from: string; role: 'driver' | 'rider'; id: string; reason: string };

/**
 * Live state for dispatch: sockets, driver positions, pending offers, and which trips each driver
 * is carrying.
 *
 * Sockets live in the process that accepted them. Everything else lives in a LiveKV: Redis when
 * REDIS_URL is set, so any number of API instances share it, or memory for a single instance.
 * Instances talk over one pub/sub channel: a message for a user whose socket is on another
 * instance is published there, and a driver's answer to an offer reaches the instance that is
 * running that trip's dispatch (the OfferBroker that waits for it).
 */
export class LiveHub {
  readonly instanceId = randomUUID();
  readonly kv: LiveKV;
  /** Key namespace (LIVE_PREFIX; tests use their own so parallel test files never meet). */
  readonly prefix: string;
  readonly store: KvDriverStore;
  readonly broker: OfferBroker;
  /** OfferChannel for dispatch: the broker, plus the shared record of live offers. */
  readonly channel: OfferChannel;
  readonly eta: EtaProvider;
  /** Resolves once this instance listens to the other instances. */
  readonly ready: Promise<void>;
  private drivers = new Map<string, Set<WebSocket>>();
  private riders = new Map<string, Set<WebSocket>>();
  /** Push notifications, when configured. Offers go by push to drivers whose app is in the background. */
  notifier?: Notifier;
  /** SMS (Twilio), when configured: texts to the passenger of a taxi ordered for someone else. */
  texts?: TextSender;
  /** Keeps each offer's answer (set by the Dispatcher: the driver's acceptance rate). */
  onOfferResult?: (driverId: string, tripId: string, result: 'accepted' | 'declined' | 'timeout', offeredAt: Date) => Promise<void>;
  /** Whether this instance runs dispatch for a trip (set by the Dispatcher). */
  isDispatching: (tripId: string) => boolean = () => false;
  /** A driver may take a new offer again; wakes the trips waiting on this instance (set by the Dispatcher). */
  onDriverFree?: (driverId: string, tripId: string) => void;
  private heartbeat?: ReturnType<typeof setInterval>;
  private closed = false;
  private log: (msg: string, e?: unknown) => void;

  constructor(opts: { kv?: LiveKV; prefix?: string; staleAfterMs?: number; eta?: EtaProvider; log?: (msg: string, e?: unknown) => void } = {}) {
    this.kv = opts.kv ?? new MemoryKV();
    this.prefix = opts.prefix ?? LIVE_PREFIX;
    this.log = opts.log ?? ((m, e) => console.error(m, e));
    this.store = new KvDriverStore(this.kv, this.prefix, 8, opts.staleAfterMs ?? 60_000);
    this.eta = opts.eta ?? new StraightLineEta(30);
    this.broker = new OfferBroker({
      sendOffer: (driverId, o) => this.sendOffer(driverId, o),
      withdrawOffer: async (driverId, tripId, reason) => {
        await this.kv.hdel(this.k(`pushed:${tripId}`), driverId);
        await this.clearOffer(driverId, tripId);
        await this.toDriver(driverId, { type: 'offer_withdrawn', trip_id: tripId, reason });
      },
    });
    this.channel = {
      offer: async (driverId, payload, timeoutSec, opts) => {
        const offeredAt = new Date();
        const r = await this.broker.offer(driverId, payload, timeoutSec, opts);
        await this.clearOffer(driverId, payload.trip_id);
        // Taken by another driver first (fleet-wide offer): not this driver's answer.
        if (r !== 'withdrawn') await this.onOfferResult?.(driverId, payload.trip_id, r, offeredAt).catch((e) => this.log('offer record failed', e));
        return r;
      },
      withdrawOthers: (tripId, keep) => this.broker.withdrawOthers(tripId, keep),
      taken: async (driverId, tripId) => {
        await this.clearOffer(driverId, tripId);
        await this.toDriver(driverId, { type: 'offer_withdrawn', trip_id: tripId, reason: 'taken' });
      },
    };
    this.ready = this.start();
  }

  private k(key: string) { return `${this.prefix}${key}`; }
  private async getJson<T>(key: string): Promise<T | null> {
    const v = await this.kv.get(this.k(key));
    return v ? (JSON.parse(v) as T) : null;
  }

  private async start() {
    await this.beat();
    if (this.kv.shared) {
      this.heartbeat = setInterval(() => void this.beat().catch((e) => this.log('live heartbeat failed', e)), HEARTBEAT_MS);
      this.heartbeat.unref();
    }
    await this.kv.subscribe(this.k('bus'), (raw) => this.onBus(JSON.parse(raw) as BusMsg));
  }

  private async beat() { await this.kv.set(this.k(`inst:${this.instanceId}`), '1', { px: INSTANCE_TTL_MS }); }

  private async bus(msg: BusMsg) { await this.kv.publish(this.k('bus'), JSON.stringify(msg)); }

  private onBus(m: BusMsg) {
    switch (m.op) {
      case 'to': if (m.from !== this.instanceId) sendLocal(this.sockets(m.role).get(m.id), m.msg); break;
      case 'respond': this.broker.respond(m.driver_id, m.trip_id, m.accept); break;
      case 'gone': this.broker.driverGone(m.driver_id); break;
      case 'cancel': if (this.isDispatching(m.trip_id)) this.broker.cancelTrip(m.trip_id); break;
      case 'free': this.onDriverFree?.(m.driver_id, m.trip_id); break;
      case 'disconnect': {
        const map = this.sockets(m.role);
        for (const ws of map.get(m.id) ?? []) ws.close(4403, m.reason);
        map.delete(m.id);
        if (m.role === 'driver') this.broker.driverGone(m.id);
        break;
      }
    }
  }

  /** Stop the heartbeat and drop this instance's socket counts (shutdown). */
  async close() {
    if (this.closed) return;
    this.closed = true;
    if (this.heartbeat) clearInterval(this.heartbeat);
    for (const role of ['driver', 'rider'] as const) {
      for (const id of this.sockets(role).keys()) await this.kv.hdel(this.k(`conn:${role}:${id}`), this.instanceId).catch(() => undefined);
    }
    await this.kv.del(this.k(`inst:${this.instanceId}`)).catch(() => undefined);
  }

  // ------------------------------------------------------------------ sockets
  private sockets(role: 'driver' | 'rider') { return role === 'driver' ? this.drivers : this.riders; }

  async addSocket(role: 'driver' | 'rider', id: string, ws: WebSocket) {
    const map = this.sockets(role);
    if (!map.has(id)) map.set(id, new Set());
    map.get(id)!.add(ws);
    await this.kv.hset(this.k(`conn:${role}:${id}`), { [this.instanceId]: String(map.get(id)!.size) });
  }

  async removeSocket(role: 'driver' | 'rider', id: string, ws: WebSocket) {
    const map = this.sockets(role);
    const set = map.get(id);
    if (!set?.delete(ws)) return;
    if (set.size) { await this.kv.hset(this.k(`conn:${role}:${id}`), { [this.instanceId]: String(set.size) }); return; }
    map.delete(id);
    await this.kv.hdel(this.k(`conn:${role}:${id}`), this.instanceId);
    if (role !== 'driver' || (await this.isConnected(id))) return;
    await this.kv.del(this.k(`bg:${id}`));
    // Drivers reachable by push keep their live offers: the offer is pushed and stays open
    // until it times out. Otherwise a closed app counts as a timeout.
    const live = await this.liveOffers(id);
    if (live.length && (await this.reachable(id))) for (const o of live) await this.pushOffer(id, o.trip_id, o.eta_sec, o.expires_at);
    else if (live.length) await this.bus({ op: 'gone', from: this.instanceId, driver_id: id });
    if (!(await this.activeTrips(id)).length) await this.store.remove(id); // keep drivers with a trip so riders still see them
  }

  /** Socket counts per instance, keeping only instances that are still alive. */
  private async connections(role: 'driver' | 'rider', id: string): Promise<{ local: number; remote: number }> {
    const local = this.sockets(role).get(id)?.size ?? 0;
    if (!this.kv.shared) return { local, remote: 0 };
    const counts = Object.entries(await this.kv.hgetall(this.k(`conn:${role}:${id}`))).filter(([inst]) => inst !== this.instanceId);
    if (!counts.length) return { local, remote: 0 };
    const alive = await this.kv.mget(counts.map(([inst]) => this.k(`inst:${inst}`)));
    const remote = counts.reduce((n, [, c], i) => n + (alive[i] ? Number(c) : 0), 0);
    return { local, remote };
  }

  async isConnected(driverId: string) {
    const c = await this.connections('driver', driverId);
    return c.local + c.remote > 0;
  }

  /** Account deleted: close its live sockets everywhere and forget its live state. */
  async disconnect(role: 'driver' | 'rider', id: string, reason = 'account_deleted') {
    await this.bus({ op: 'disconnect', from: this.instanceId, role, id, reason });
    await this.kv.del(this.k(`conn:${role}:${id}`));
    if (role === 'driver') {
      await this.kv.del(this.k(`profile:${id}`), this.k(`bg:${id}`), this.k(`trips:${id}`));
      await this.store.remove(id);
    }
  }

  /** The driver app reports when it goes to the background or comes back. */
  async setAppState(driverId: string, state: 'active' | 'background') {
    if (state === 'background') {
      await this.kv.set(this.k(`bg:${driverId}`), '1', { px: DAY_MS });
      // Anything on screen right now would go unseen: push it.
      for (const o of await this.liveOffers(driverId)) await this.pushOffer(driverId, o.trip_id, o.eta_sec, o.expires_at);
    } else await this.kv.del(this.k(`bg:${driverId}`));
  }

  toDriver(id: string, msg: ServerMessage): Promise<boolean> { return this.to('driver', id, msg); }
  toRider(id: string, msg: ServerMessage): Promise<boolean> { return this.to('rider', id, msg); }

  /** Send to every socket of a user, on this instance and on the others. True if any received it. */
  private async to(role: 'driver' | 'rider', id: string, msg: ServerMessage): Promise<boolean> {
    const local = sendLocal(this.sockets(role).get(id), msg);
    const { remote } = await this.connections(role, id);
    if (remote) await this.bus({ op: 'to', from: this.instanceId, role, id, msg });
    return local || remote > 0;
  }

  // ------------------------------------------------------------------ offers
  /** Trip snapshot shown in offers. Set by the dispatcher before offering. */
  async setOfferTrip(trip: LiveTrip) { await this.kv.set(this.k(`offertrip:${trip.id}`), JSON.stringify(trip), { px: 30 * 60_000 }); }
  private offerTrip(tripId: string) { return this.getJson<LiveTrip>(`offertrip:${tripId}`); }

  private async sendOffer(driverId: string, o: { trip_id: string; eta_sec: number; batched?: boolean; chained?: boolean; expires_at: number; timeout_sec: number }): Promise<boolean> {
    const trip = await this.offerTrip(o.trip_id);
    if (!trip) return false;
    // Recorded for every instance: the driver may answer on any of them, or reopen the app later.
    const live: LiveOffer = { driver_id: driverId, ...o };
    await this.kv.set(this.k(`offer:${o.trip_id}`), JSON.stringify(live), { px: o.timeout_sec * 1000 });
    await this.kv.sadd(this.k(`offers:${driverId}`), o.trip_id);
    await this.kv.pexpire(this.k(`offers:${driverId}`), DAY_MS);
    // App in the background or closed: the offer goes by push, and is answered once the driver
    // opens the app from the notification (the socket re-sends live offers). A backgrounded app
    // still gets it on the socket, in case it is alive.
    const background = !!(await this.kv.get(this.k(`bg:${driverId}`)));
    const pushed = background && (await this.pushOffer(driverId, o.trip_id, o.eta_sec, o.expires_at));
    const onSocket = await this.toDriver(driverId, { type: 'offer', trip, eta_sec: Math.round(o.eta_sec), batched: !!o.batched, chained: !!o.chained, expires_at: o.expires_at, expires_in_ms: Math.max(0, o.expires_at - Date.now()), timeout_sec: o.timeout_sec });
    if (pushed || onSocket) return true;
    if (await this.pushOffer(driverId, o.trip_id, o.eta_sec, o.expires_at)) return true;
    await this.clearOffer(driverId, o.trip_id);
    return false;
  }

  private async clearOffer(driverId: string, tripId: string) {
    const raw = await this.kv.get(this.k(`offer:${tripId}`));
    if (raw && (JSON.parse(raw) as LiveOffer).driver_id === driverId) await this.kv.delIfEquals(this.k(`offer:${tripId}`), raw);
    await this.kv.srem(this.k(`offers:${driverId}`), tripId);
  }

  /** Offers waiting for this driver's answer, whichever instance sent them. */
  async liveOffers(driverId: string): Promise<LiveOffer[]> {
    const tripIds = await this.kv.sunion([this.k(`offers:${driverId}`)]);
    if (!tripIds.length) return [];
    const vals = await this.kv.mget(tripIds.map((t) => this.k(`offer:${t}`)));
    const now = Date.now();
    const out: LiveOffer[] = [];
    for (let i = 0; i < tripIds.length; i++) {
      const o = vals[i] ? (JSON.parse(vals[i]!) as LiveOffer) : null;
      if (o && o.driver_id === driverId && o.expires_at > now) out.push(o);
      else await this.kv.srem(this.k(`offers:${driverId}`), tripIds[i]!);
    }
    return out;
  }

  /** Live offers to re-send when a driver reconnects (e.g. opened the app from an offer notification). */
  async liveOfferMessages(driverId: string): Promise<ServerMessage[]> {
    const out: ServerMessage[] = [];
    for (const o of await this.liveOffers(driverId)) {
      const trip = await this.offerTrip(o.trip_id);
      if (trip) out.push({ type: 'offer', trip, eta_sec: Math.round(o.eta_sec), batched: !!o.batched, chained: !!o.chained, expires_at: o.expires_at, expires_in_ms: Math.max(0, o.expires_at - Date.now()), timeout_sec: o.timeout_sec });
    }
    return out;
  }

  /**
   * Driver's answer, from a socket on any instance. Returns false when there is no live offer
   * for this driver and trip (late or forged).
   */
  async respond(driverId: string, tripId: string, accept: boolean): Promise<boolean> {
    if (this.broker.respond(driverId, tripId, accept)) return true;
    const o = await this.getJson<LiveOffer>(`offer:${tripId}`);
    if (!o || o.driver_id !== driverId || o.expires_at <= Date.now()) return false;
    await this.bus({ op: 'respond', from: this.instanceId, driver_id: driverId, trip_id: tripId, accept });
    return true;
  }

  /** The rider cancelled: withdraw the live offer on whichever instance is dispatching the trip. */
  async cancelTrip(tripId: string) {
    if (this.isDispatching(tripId)) this.broker.cancelTrip(tripId);
    await this.bus({ op: 'cancel', from: this.instanceId, trip_id: tripId });
  }

  /**
   * This driver is done with `tripId` (offer declined, expired or withdrawn; trip cancelled or finished):
   * trips waiting for a driver, on any instance, try again now instead of at their next round.
   */
  async driverFree(driverId: string, tripId: string) {
    // Only speeds things up (the next round still comes), so a failure must not fail the caller.
    await this.bus({ op: 'free', from: this.instanceId, driver_id: driverId, trip_id: tripId }).catch((e) => this.log('driver free signal failed', e));
  }

  /** Dispatch for a trip is over. */
  async offerDone(tripId: string) {
    await this.kv.del(this.k(`offertrip:${tripId}`), this.k(`pushed:${tripId}`));
  }

  private async reachable(driverId: string) { return !!this.notifier && (await this.notifier.refreshReachable(driverId).catch(() => false)); }

  private async pushOffer(driverId: string, tripId: string, etaSec: number, expiresAt: number): Promise<boolean> {
    const trip = await this.offerTrip(tripId);
    if (!trip || !(await this.reachable(driverId))) return false;
    // Once per driver and trip, whichever instance notices first.
    if ((await this.kv.hincrby(this.k(`pushed:${tripId}`), driverId, 1)) > 1) return true;
    await this.kv.pexpire(this.k(`pushed:${tripId}`), 30 * 60_000);
    this.notifier!.offer(driverId, { id: trip.id, service_type: trip.service_type, customer_id: '', driver_id: driverId, pickup_address: trip.pickup_address }, etaSec, expiresAt);
    return true;
  }

  // ------------------------------------------------------------------ "almost there"
  /** True the first time it is called for a trip (any instance). */
  async markNearby(tripId: string) { return this.kv.set(this.k(`nearby:${tripId}`), '1', { nx: true, px: DAY_MS }); }
  async clearNearby(tripId: string) { await this.kv.del(this.k(`nearby:${tripId}`)); }

  // ------------------------------------------------------------------ driver state
  async setProfile(p: DriverProfileState) {
    await this.kv.set(this.k(`profile:${p.driver_id}`), JSON.stringify(p), { px: DAY_MS });
    if (!(await this.store.get(p.driver_id))) return;
    if (p.active_mode === 'offline' && !(await this.activeTrips(p.driver_id)).length) await this.store.remove(p.driver_id);
    else await this.store.patch(p.driver_id, p);
  }

  profile(id: string) { return this.getJson<DriverProfileState>(`profile:${id}`); }

  /** New GPS fix. Returns the riders to notify (driver's active trips). */
  async updateLocation(driverId: string, lat: number, lng: number): Promise<ActiveTrip[]> {
    const p = await this.profile(driverId);
    if (!p) return [];
    const active = await this.activeTrips(driverId);
    if (p.active_mode === 'offline' && active.length === 0) return [];
    if (!(await this.store.patch(driverId, { lat, lng }))) {
      await this.store.upsert(liveState(p, lat, lng, active));
      // A run put in order before the position was known is ordered again from here.
      if (active.length) await this.syncLoad(driverId, !!(await this.getJson<StoredRun>(`run:${driverId}`))?.unplaced);
    }
    return active;
  }

  async location(driverId: string): Promise<{ lat: number; lng: number } | null> {
    const d = await this.store.get(driverId);
    return d ? { lat: d.lat, lng: d.lng } : null;
  }

  /**
   * Seconds to the next stop for the rider's banner and "almost there", on real roads.
   *
   * A road ETA (the dispatch EtaProvider: Google Routes with traffic in production) is asked at
   * most once per ETA_REFRESH_MS per driver and stop, or sooner when the driver has strayed more
   * than ETA_REROUTE_M from where it was computed. Between two road answers it is scaled by the
   * straight-line distance left, so it counts down smoothly with each GPS fix. If the road ETA
   * fails, the straight-line estimate is used.
   */
  async etaTo(driverId: string, to: { lat: number; lng: number }): Promise<number | null> {
    const at = await this.location(driverId);
    if (!at) return null;
    const straight = straightSec(at, to);
    const key = this.k(`eta:${driverId}:${to.lat.toFixed(5)},${to.lng.toFixed(5)}`);
    const raw = await this.kv.get(key);
    const cached = raw ? (JSON.parse(raw) as RoadEta) : null;
    const now = Date.now();
    const fresh = cached && now - cached.at < ETA_REFRESH_MS && haversineM(cached.from, at) < ETA_REROUTE_M;
    if (fresh) return scaleEta(cached, at, to, straight);
    // One instance asks the road provider; the others keep scaling the last answer meanwhile.
    if (!(await this.kv.set(`${key}:lock`, '1', { nx: true, px: 10_000 }))) return cached ? scaleEta(cached, at, to, straight) : straight;
    try {
      const sec = (await this.eta.matrix([at], [to]))[0]?.[0];
      if (sec == null || !Number.isFinite(sec)) return straight;
      const road: RoadEta = { sec: Math.round(sec), at: now, from: at };
      await this.kv.set(key, JSON.stringify(road), { px: 2 * 3600_000 });
      return road.sec;
    } catch (e) {
      this.log('rider ETA: road time failed, using straight line', e);
      return cached ? scaleEta(cached, at, to, straight) : straight;
    } finally {
      await this.kv.del(`${key}:lock`);
    }
  }

  /**
   * Seconds until the driver can be at this trip's pickup. Normally the road ETA to it; for a
   * chained trip (another taxi passenger still aboard) the time to that drop-off, the drop-off
   * itself, then the straight-line estimate from there to the pickup.
   */
  async pickupEta(driverId: string, tripId: string, pickup: { lat: number; lng: number }): Promise<number | null> {
    const run = await this.runEta(driverId, tripId);
    if (run) return run.eta_sec;
    const ahead = await this.chainedBehind(driverId, tripId);
    if (!ahead) return this.etaTo(driverId, pickup);
    const toDrop = await this.etaTo(driverId, ahead.dropoff);
    return toDrop == null ? null : toDrop + CHAIN_DROPOFF_SEC + straightSec(ahead.dropoff, pickup);
  }

  /**
   * A parcel on a run of several: seconds until the courier is at its next stop (its pickup, or its
   * drop-off once aboard), counting the stops that come before it, and how many those are. Road time to
   * the courier's next stop, then straight-line estimates. null when the trip is not on a parcel run.
   */
  async runEta(driverId: string, tripId: string): Promise<{ eta_sec: number | null; stops_before: number } | null> {
    const d = await this.store.get(driverId);
    if (!d || d.active_trip_type !== 'parcel') return null;
    const i = d.waypoints.findIndex((w) => w.parcel_id === tripId);
    if (i < 0) return null;
    let sec = await this.etaTo(driverId, d.waypoints[0]!);
    for (let k = 1; k <= i && sec != null; k++) sec += RUN_STOP_SEC + straightSec(d.waypoints[k - 1]!, d.waypoints[k]!);
    return { eta_sec: sec, stops_before: i };
  }

  /** The courier's stops in the order to do them (parcels only; empty for taxis). */
  async route(driverId: string): Promise<RouteStop[]> {
    const list = await this.activeTrips(driverId);
    if (!list.length || list.some((t) => t.service_type !== 'parcel')) return [];
    const run = await this.getJson<StoredRun>(`run:${driverId}`);
    return routeStops(orderStops(list, run?.order).stops);
  }

  /** The taxi ride still aboard when this (not yet picked up) trip was chained behind it, if any. */
  async chainedBehind(driverId: string, tripId: string): Promise<ActiveTrip | null> {
    const list = await this.activeTrips(driverId);
    const me = list.find((t) => t.trip_id === tripId);
    if (!me || me.picked_up || me.service_type !== 'taxi') return null;
    return list.find((t) => t.trip_id !== tripId && t.service_type === 'taxi' && t.picked_up) ?? null;
  }

  /** Called once a trip is matched (or restored after a restart). */
  async attachTrip(driverId: string, t: { id: string; customer_id: string; service_type: 'taxi' | 'parcel'; status: string; pickup: { lat: number; lng: number }; dropoff: { lat: number; lng: number }; parcel_size?: keyof typeof SIZE_UNITS | null; parcel_units?: number; is_express?: boolean | null }, attachedAt = Date.now()) {
    const units = t.service_type === 'parcel' ? t.parcel_units ?? SIZE_UNITS[t.parcel_size ?? 'small'] : 0;
    const trip: ActiveTrip = {
      trip_id: t.id, customer_id: t.customer_id, service_type: t.service_type, units, attached_at: attachedAt,
      pickup: { ...t.pickup, kind: 'pickup', parcel_id: t.id }, dropoff: { ...t.dropoff, kind: 'dropoff', parcel_id: t.id },
      picked_up: t.status === 'picked_up' || t.status === 'in_progress',
      ...(t.status === 'arrived' ? { arrived: true } : {}), ...(t.is_express ? { express: true } : {}),
    };
    await this.kv.hset(this.k(`trips:${driverId}`), { [t.id]: JSON.stringify(trip) });
    await this.syncLoad(driverId);
  }

  /** Forget live trips for a driver (before reloading them from the database). */
  async resetTrips(driverId: string) {
    await this.kv.del(this.k(`trips:${driverId}`));
    await this.syncLoad(driverId);
  }

  async markPickedUp(driverId: string, tripId: string) { await this.markTrip(driverId, tripId, { picked_up: true }); }
  /** Courier at a parcel's pickup: that stop is finished first. */
  async markArrived(driverId: string, tripId: string) { await this.markTrip(driverId, tripId, { arrived: true }); }

  private async markTrip(driverId: string, tripId: string, change: Partial<ActiveTrip>) {
    const raw = (await this.kv.hgetall(this.k(`trips:${driverId}`)))[tripId];
    if (!raw) return;
    await this.kv.hset(this.k(`trips:${driverId}`), { [tripId]: JSON.stringify({ ...JSON.parse(raw), ...change }) });
    // Arrived somewhere other than the next stop: the rest is put in order again from there.
    const first = change.arrived ? (await this.route(driverId))[0] : undefined;
    await this.syncLoad(driverId, !!first && first.trip_id !== tripId);
  }

  async detachTrip(driverId: string, tripId: string) {
    await this.kv.hdel(this.k(`trips:${driverId}`), tripId);
    await this.syncLoad(driverId);
    if (!(await this.activeTrips(driverId)).length) {
      const p = await this.profile(driverId);
      if (p?.active_mode === 'offline' || !(await this.isConnected(driverId))) { await this.store.remove(driverId); return; }
    }
    await this.driverFree(driverId, tripId);
  }

  async activeTrips(driverId: string): Promise<ActiveTrip[]> {
    return Object.values(await this.kv.hgetall(this.k(`trips:${driverId}`)))
      .map((v) => JSON.parse(v) as ActiveTrip)
      .sort((a, b) => a.attached_at - b.attached_at);
  }

  /**
   * Writes the driver's load. A courier's parcels keep the order worked out when the last one was added
   * (finished stops just drop out, so the next stop never changes under the courier); a new parcel, or
   * `replan`, works the order out again (planRun). The courier's app gets the order each time.
   */
  private async syncLoad(driverId: string, replan = false) {
    const list = await this.activeTrips(driverId);
    let run: StoredRun | null = null;
    const parcels = list.length > 0 && list.every((t) => t.service_type === 'parcel');
    if (parcels) {
      run = await this.getJson<StoredRun>(`run:${driverId}`);
      if (replan || !run || !orderStops(list, run.order).complete) {
        const at = await this.location(driverId);
        const items = list.map((t) => ({ id: t.trip_id, pickup: t.pickup, dropoff: t.dropoff, picked_up: t.picked_up, arrived: t.arrived, express: t.express }));
        const stops = await planRun(at, items, this.eta).catch((e) => {
          this.log('courier run: road times failed, using straight line', e);
          return planRun(at, items, new StraightLineEta(30));
        });
        run = { order: stops.map(stopKey), ...(at ? {} : { unplaced: true }) };
        await this.kv.set(this.k(`run:${driverId}`), JSON.stringify(run), { px: DAY_MS });
      }
    }
    const load = loadOf(list, run?.order);
    await this.store.patch(driverId, load);
    if (parcels) await this.toDriver(driverId, { type: 'route', stops: routeStops(load.waypoints) });
  }
}

/** Time to let a passenger out and pay, in chained-trip ETAs (same as DEFAULT_CONFIG.chain_dropoff_sec). */
const CHAIN_DROPOFF_SEC = 60;

/** Road ETAs are refreshed this often per driver and stop (Google Routes costs per call). */
export const ETA_REFRESH_MS = 60_000;
/** ...or sooner, once the driver is this far from where the last road ETA was computed. */
export const ETA_REROUTE_M = 800;
type RoadEta = { sec: number; at: number; from: { lat: number; lng: number } };

/** Straight line x 1.3 at 30 km/h: the old estimate, now only the fallback. */
function straightSec(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  return Math.round((haversineM(a, b) * 1.3) / 1000 / 30 * 3600);
}

/** The last road ETA, shrunk in proportion to the straight-line distance still to go. */
function scaleEta(c: RoadEta, at: { lat: number; lng: number }, to: { lat: number; lng: number }, straightNow: number): number {
  const then = straightSec(c.from, to);
  if (then <= 0) return 0;
  return Math.max(0, Math.round(c.sec * Math.min(1.5, straightNow / then)));
}

/** Time at a parcel stop (find the door, photo, PIN), in the ETAs of the stops after it. */
const RUN_STOP_SEC = 180;
/** The order of a courier's run, as stop keys; may still name stops already done. unplaced: made without a GPS position. */
interface StoredRun { order: string[]; unplaced?: boolean }
const stopKey = (s: Stop) => `${s.parcel_id}:${s.kind}`;
const routeStops = (stops: Stop[]): RouteStop[] => stops.map((s) => ({ trip_id: s.parcel_id, kind: s.kind }));

/** Remaining stops, in the run's order. complete: the run knows every one of them. */
function orderStops(list: ActiveTrip[], order: string[] = []): { stops: Stop[]; complete: boolean } {
  const left = list.flatMap((t) => (t.picked_up ? [t.dropoff] : [t.pickup, t.dropoff]).map((s): Stop => (t.express ? { ...s, express: true } : s)));
  const rank = new Map(order.map((k, i) => [k, i]));
  const pos = (s: Stop) => rank.get(stopKey(s)) ?? Infinity;
  const known = left.filter((s) => pos(s) !== Infinity).sort((a, b) => pos(a) - pos(b));
  return { stops: [...known, ...left.filter((s) => pos(s) === Infinity)], complete: known.length === left.length };
}

/** What a driver carries and the stops left: taxis in the order accepted, parcels in the run's order. */
function loadOf(list: ActiveTrip[], order?: string[]): Pick<DriverState, 'active_trip_type' | 'load_units' | 'waypoints'> {
  return {
    active_trip_type: list.some((t) => t.service_type === 'taxi') ? 'taxi' : list.length ? 'parcel' : 'none',
    load_units: list.reduce((a, t) => a + t.units, 0),
    waypoints: orderStops(list, order).stops,
  };
}

function liveState(p: DriverProfileState, lat: number, lng: number, active: ActiveTrip[]): DriverState {
  return { ...p, lat, lng, ...loadOf(active) };
}

function sendLocal(set: Set<WebSocket> | undefined, msg: ServerMessage): boolean {
  if (!set?.size) return false;
  const data = JSON.stringify(msg);
  let ok = false;
  for (const ws of set) {
    if (ws.readyState === 1) { ws.send(data); ok = true; }
  }
  return ok;
}
