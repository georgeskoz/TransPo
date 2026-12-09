import type { WebSocket } from 'ws';
import {
  MemoryDriverStore, OfferBroker, StraightLineEta, haversineM,
  type DriverState, type EtaProvider, type Stop,
} from '@transpo/dispatch';
import type { LiveTrip, ServerMessage } from './protocol';
import type { Notifier } from '../push';

/** Driver fields that come from the database (everything but position and live trip load). */
export type DriverProfileState = Pick<DriverState,
  'driver_id' | 'can_drive_taxi' | 'can_deliver_parcel' | 'active_mode' | 'permits' | 'capacity_units' | 'acceptance_rate'>;

export const SIZE_UNITS = { small: 1, medium: 2, large: 4 } as const;
export const VEHICLE_CAPACITY: Record<string, number> = { car: 6, suv_van: 10, ebike_scooter: 2, bicycle: 2 };

interface ActiveTrip { trip_id: string; customer_id: string; service_type: 'taxi' | 'parcel'; units: number; pickup: Stop; dropoff: Stop; picked_up: boolean }

/**
 * In-process live state: sockets, live driver positions (MemoryDriverStore), pending offers,
 * and which trips each driver is carrying. Single API instance for now; the Redis store and
 * a pub/sub fan-out replace the in-memory parts when we run more than one instance.
 */
export class LiveHub {
  readonly store: MemoryDriverStore;
  readonly broker: OfferBroker;
  readonly eta: EtaProvider;
  private drivers = new Map<string, Set<WebSocket>>();
  private riders = new Map<string, Set<WebSocket>>();
  private profiles = new Map<string, DriverProfileState>();
  private trips = new Map<string, Map<string, ActiveTrip>>(); // driver -> trip -> info
  /** Trip snapshots for offers, filled by the dispatcher before offering. */
  readonly offerTrips = new Map<string, LiveTrip>();
  /** Push notifications, when configured. Offers go by push to drivers whose app is in the background. */
  notifier?: Notifier;
  /** Drivers whose app said it went to the background (socket may linger, nobody is looking). */
  private backgrounded = new Set<string>();
  /** `${driver}:${trip}` offers already sent by push, so a closing socket does not send them twice. */
  private pushedOffers = new Set<string>();

  constructor(opts: { staleAfterMs?: number; eta?: EtaProvider } = {}) {
    this.store = new MemoryDriverStore(8, opts.staleAfterMs ?? 60_000);
    this.eta = opts.eta ?? new StraightLineEta(30);
    this.broker = new OfferBroker({
      sendOffer: (driverId, o) => {
        const trip = this.offerTrips.get(o.trip_id);
        if (!trip) return false;
        const onSocket = this.toDriver(driverId, { type: 'offer', trip, eta_sec: Math.round(o.eta_sec), batched: !!o.batched, expires_at: o.expires_at, timeout_sec: o.timeout_sec });
        // App closed or in the background: the offer goes by push, and is answered once the
        // driver opens the app from the notification (the socket re-sends live offers).
        if ((!onSocket || this.backgrounded.has(driverId)) && this.pushOffer(driverId, o.trip_id, o.eta_sec, o.expires_at)) return true;
        return onSocket;
      },
      withdrawOffer: (driverId, trip_id, reason) => {
        this.pushedOffers.delete(`${driverId}:${trip_id}`);
        this.toDriver(driverId, { type: 'offer_withdrawn', trip_id, reason });
      },
    });
  }

  // ------------------------------------------------------------------ sockets
  addSocket(role: 'driver' | 'rider', id: string, ws: WebSocket) {
    const map = role === 'driver' ? this.drivers : this.riders;
    if (!map.has(id)) map.set(id, new Set());
    map.get(id)!.add(ws);
  }

  removeSocket(role: 'driver' | 'rider', id: string, ws: WebSocket) {
    const map = role === 'driver' ? this.drivers : this.riders;
    const set = map.get(id);
    set?.delete(ws);
    if (set && set.size === 0) {
      map.delete(id);
      if (role === 'driver') {
        this.backgrounded.delete(id);
        // Drivers reachable by push keep their live offers: the offer is pushed and stays open
        // until it times out. Otherwise a closed app counts as a timeout.
        const live = this.broker.liveOffers(id);
        if (live.length && this.notifier?.isReachable(id)) live.forEach((o) => this.pushOffer(id, o.trip_id, o.eta_sec, o.expires_at));
        else this.broker.driverGone(id);
        if (!this.trips.get(id)?.size) this.store.remove(id); // keep drivers with a trip so riders still see them
      }
    }
  }

  /** Account deleted: close its live sockets and forget its in-memory state. */
  disconnect(role: 'driver' | 'rider', id: string, reason = 'account_deleted') {
    const map = role === 'driver' ? this.drivers : this.riders;
    for (const ws of map.get(id) ?? []) ws.close(4403, reason);
    map.delete(id);
    if (role === 'driver') {
      this.broker.driverGone(id);
      this.profiles.delete(id);
      this.backgrounded.delete(id);
      this.trips.delete(id);
      this.store.remove(id);
    }
  }

  /** The driver app reports when it goes to the background or comes back. */
  setAppState(driverId: string, state: 'active' | 'background') {
    if (state === 'background') {
      this.backgrounded.add(driverId);
      // Anything on screen right now would go unseen: push it.
      for (const o of this.broker.liveOffers(driverId)) this.pushOffer(driverId, o.trip_id, o.eta_sec, o.expires_at);
    } else this.backgrounded.delete(driverId);
  }

  /** Live offers to re-send when a driver reconnects (e.g. opened the app from an offer notification). */
  liveOfferMessages(driverId: string): ServerMessage[] {
    return this.broker.liveOffers(driverId).flatMap((o) => {
      const trip = this.offerTrips.get(o.trip_id);
      return trip ? [{ type: 'offer' as const, trip, eta_sec: Math.round(o.eta_sec), batched: !!o.batched, expires_at: o.expires_at, timeout_sec: o.timeout_sec }] : [];
    });
  }

  /** Dispatch for a trip is over. */
  offerDone(tripId: string) {
    this.offerTrips.delete(tripId);
    for (const k of this.pushedOffers) if (k.endsWith(`:${tripId}`)) this.pushedOffers.delete(k);
  }

  private pushOffer(driverId: string, tripId: string, etaSec: number, expiresAt: number): boolean {
    const trip = this.offerTrips.get(tripId);
    if (!trip || !this.notifier?.isReachable(driverId)) return false;
    const key = `${driverId}:${tripId}`;
    if (this.pushedOffers.has(key)) return true;
    this.pushedOffers.add(key);
    this.notifier.offer(driverId, { id: trip.id, service_type: trip.service_type, customer_id: '', driver_id: driverId, pickup_address: trip.pickup_address }, etaSec, expiresAt);
    return true;
  }

  isConnected(driverId: string) { return (this.drivers.get(driverId)?.size ?? 0) > 0; }

  toDriver(id: string, msg: ServerMessage): boolean { return send(this.drivers.get(id), msg); }
  toRider(id: string, msg: ServerMessage): boolean { return send(this.riders.get(id), msg); }

  // ------------------------------------------------------------------ driver state
  setProfile(p: DriverProfileState) {
    this.profiles.set(p.driver_id, p);
    const live = this.store.get(p.driver_id);
    if (!live) return;
    if (p.active_mode === 'offline' && !this.trips.get(p.driver_id)?.size) this.store.remove(p.driver_id);
    else this.store.patch(p.driver_id, p);
  }

  profile(id: string) { return this.profiles.get(id); }

  /** New GPS fix. Returns the riders to notify (driver's active trips). */
  updateLocation(driverId: string, lat: number, lng: number): ActiveTrip[] {
    const p = this.profiles.get(driverId);
    if (!p) return [];
    const active = [...(this.trips.get(driverId)?.values() ?? [])];
    if (p.active_mode === 'offline' && active.length === 0) return [];
    if (this.store.get(driverId)) this.store.patch(driverId, { lat, lng });
    else this.store.upsert(this.liveState(p, lat, lng));
    return active;
  }

  location(driverId: string): { lat: number; lng: number } | null {
    const d = this.store.get(driverId);
    return d ? { lat: d.lat, lng: d.lng } : null;
  }

  /** Rough seconds to the next stop for the rider's banner (straight line at 30 km/h). */
  etaTo(driverId: string, to: { lat: number; lng: number }): number | null {
    const at = this.location(driverId);
    return at ? Math.round((haversineM(at, to) * 1.3) / 1000 / 30 * 3600) : null;
  }

  /** Called once a trip is matched (or restored after a restart). */
  attachTrip(driverId: string, t: { id: string; customer_id: string; service_type: 'taxi' | 'parcel'; status: string; pickup: { lat: number; lng: number }; dropoff: { lat: number; lng: number }; parcel_size?: keyof typeof SIZE_UNITS | null }) {
    if (!this.trips.has(driverId)) this.trips.set(driverId, new Map());
    const units = t.service_type === 'parcel' ? SIZE_UNITS[t.parcel_size ?? 'small'] : 0;
    this.trips.get(driverId)!.set(t.id, {
      trip_id: t.id, customer_id: t.customer_id, service_type: t.service_type, units,
      pickup: { ...t.pickup, kind: 'pickup', parcel_id: t.id }, dropoff: { ...t.dropoff, kind: 'dropoff', parcel_id: t.id },
      picked_up: t.status === 'picked_up' || t.status === 'in_progress',
    });
    this.syncLoad(driverId);
  }

  /** Forget in-memory trips for a driver (before reloading them from the database). */
  resetTrips(driverId: string) {
    this.trips.delete(driverId);
    this.syncLoad(driverId);
  }

  markPickedUp(driverId: string, tripId: string) {
    const t = this.trips.get(driverId)?.get(tripId);
    if (t) { t.picked_up = true; this.syncLoad(driverId); }
  }

  detachTrip(driverId: string, tripId: string) {
    this.trips.get(driverId)?.delete(tripId);
    this.syncLoad(driverId);
    const p = this.profiles.get(driverId);
    if (!this.trips.get(driverId)?.size && (!this.isConnected(driverId) || p?.active_mode === 'offline')) this.store.remove(driverId);
  }

  activeTrips(driverId: string) { return [...(this.trips.get(driverId)?.values() ?? [])]; }

  private syncLoad(driverId: string) {
    const list = this.activeTrips(driverId);
    const type = list.some((t) => t.service_type === 'taxi') ? 'taxi' : list.length ? 'parcel' : 'none';
    // Remaining stops in the order the trips were accepted. Good enough for the insertion
    // heuristic; a route optimiser can reorder these later.
    const waypoints = list.flatMap((t) => (t.picked_up ? [t.dropoff] : [t.pickup, t.dropoff]));
    this.store.patch(driverId, { active_trip_type: type, load_units: list.reduce((a, t) => a + t.units, 0), waypoints });
  }

  private liveState(p: DriverProfileState, lat: number, lng: number): DriverState {
    const list = this.activeTrips(p.driver_id);
    return {
      ...p, lat, lng,
      active_trip_type: list.some((t) => t.service_type === 'taxi') ? 'taxi' : list.length ? 'parcel' : 'none',
      load_units: list.reduce((a, t) => a + t.units, 0),
      waypoints: list.flatMap((t) => (t.picked_up ? [t.dropoff] : [t.pickup, t.dropoff])),
    };
  }
}

function send(set: Set<WebSocket> | undefined, msg: ServerMessage): boolean {
  if (!set?.size) return false;
  const data = JSON.stringify(msg);
  let ok = false;
  for (const ws of set) {
    if (ws.readyState === 1) { ws.send(data); ok = true; }
  }
  return ok;
}
