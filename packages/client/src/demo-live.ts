/**
 * Demo mode stand-in for the live feed, so the apps show the same screens without a server:
 * a driver going online gets an offer after a few seconds, and a rider's request is matched,
 * approached and completed on a timer.
 */
import type { LiveConnection, LiveHandlers, LiveServerMessage, LiveTrip, TripStatus } from './live';
import type { LatLng } from './index';

type Listener = (m: LiveServerMessage) => void;

export class DemoLive {
  private listeners = new Set<Listener>();
  private trips = new Map<string, LiveTrip & { pin?: string }>();
  private timers: ReturnType<typeof setTimeout>[] = [];
  private offerTimer?: ReturnType<typeof setTimeout>;

  constructor(private speedup = 1) {}

  connect(h: LiveHandlers & { role: 'driver' | 'rider' }): LiveConnection {
    const l: Listener = (m) => h.onMessage(m);
    this.listeners.add(l);
    setTimeout(() => { h.onConnection?.(true); l({ type: 'hello', role: h.role, trips: [] }); }, 0);
    return {
      send: (msg) => {
        if (msg.type !== 'offer_response') return;
        const t = this.trips.get(msg.trip_id);
        if (!t || t.status !== 'requested') return;
        if (msg.accept) this.set(t.id, 'matched', { driver_id: 'demo-driver' });
        else { this.trips.delete(t.id); }
      },
      close: () => { this.listeners.delete(l); },
    };
  }

  private emit(m: LiveServerMessage) { this.listeners.forEach((l) => l(m)); }
  private later(ms: number, fn: () => void) { this.timers.push(setTimeout(fn, ms / this.speedup)); }

  private set(id: string, status: TripStatus, extra: Partial<LiveTrip> = {}) {
    const t = this.trips.get(id);
    if (!t) return;
    Object.assign(t, extra, { status });
    const { pin: _pin, ...trip } = t;
    this.emit({ type: 'trip', trip });
  }

  /** Driver demo: offer a nearby trip once they go online. */
  driverOnline(mode: 'offline' | 'taxi' | 'parcel' | 'both') {
    clearTimeout(this.offerTimer);
    if (mode === 'offline') return;
    this.offerTimer = setTimeout(() => {
      const parcel = mode === 'parcel';
      const id = `demo-offer-${Date.now()}`;
      const trip: LiveTrip = {
        id, service_type: parcel ? 'parcel' : 'taxi', status: 'requested', driver_id: null,
        pickup: { lat: 45.4255, lng: -75.6925 }, dropoff: parcel ? { lat: 45.4019, lng: -75.6835 } : { lat: 45.3225, lng: -75.6692 },
        pickup_address: 'Rideau Centre', dropoff_address: parcel ? 'Lansdowne Park' : 'Ottawa Airport (YOW)',
        total_cents: parcel ? 1475 : 2854, payout_cents: parcel ? 1180 : 2283,
        parcel: parcel ? { size: 'small', is_express: false, recipient_name: 'Marie', instructions: null } : undefined,
      };
      this.trips.set(id, { ...trip, pin: parcel ? '1234' : undefined });
      this.emit({ type: 'offer', trip, eta_sec: 240, batched: false, expires_at: Date.now() + 15_000, timeout_sec: 15 });
      this.offerTimer = setTimeout(() => {
        if (this.trips.get(id)?.status === 'requested') { this.trips.delete(id); this.emit({ type: 'offer_withdrawn', trip_id: id, reason: 'timeout' }); }
      }, 15_000);
    }, 3000 / this.speedup);
  }

  /** Driver demo: move a trip along. Parcels need the PIN 1234. */
  advance(id: string, status: TripStatus, pin?: string): LiveTrip {
    const t = this.trips.get(id);
    if (!t) throw new Error('trip_not_found');
    if (t.service_type === 'parcel' && status === 'completed' && pin !== t.pin) throw new Error('wrong_delivery_pin');
    this.set(id, status);
    const { pin: _pin, ...trip } = t;
    return trip;
  }

  /** Rider demo: a driver accepts, drives over, picks up and completes on a timer. */
  riderRequested(trip: { id: string; service_type: 'taxi' | 'parcel'; total_cents: number }, pickup: LatLng, dropoff: LatLng) {
    const start = { lat: pickup.lat - 0.012, lng: pickup.lng + 0.01 };
    this.trips.set(trip.id, {
      id: trip.id, service_type: trip.service_type, status: 'requested', driver_id: null, pickup, dropoff,
      pickup_address: null, dropoff_address: null, total_cents: trip.total_cents,
    });
    this.emit({ type: 'trip', trip: { ...this.trips.get(trip.id)! } });
    this.later(3000, () => this.set(trip.id, 'matched', { driver_id: 'demo-driver', driver_location: start }));
    for (let i = 1; i <= 4; i++) {
      this.later(3000 + i * 2000, () => {
        const f = i / 5;
        const at = { lat: start.lat + (pickup.lat - start.lat) * f, lng: start.lng + (pickup.lng - start.lng) * f };
        if (this.trips.get(trip.id)?.status !== 'matched') return;
        this.trips.get(trip.id)!.driver_location = at;
        this.emit({ type: 'driver_location', trip_id: trip.id, ...at, eta_sec: Math.round((1 - f) * 300) });
      });
    }
    this.later(13_000, () => this.trips.get(trip.id)?.status === 'matched' && this.set(trip.id, 'arrived', { driver_location: pickup }));
    this.later(18_000, () => this.trips.get(trip.id)?.status === 'arrived' && this.set(trip.id, trip.service_type === 'taxi' ? 'in_progress' : 'picked_up'));
    this.later(30_000, () => ['in_progress', 'picked_up'].includes(this.trips.get(trip.id)?.status ?? '') && this.set(trip.id, 'completed', { driver_location: dropoff }));
  }

  cancel(id: string): LiveTrip {
    const t = this.trips.get(id);
    if (!t || !['requested', 'matched', 'arrived'].includes(t.status)) throw new Error('invalid_transition');
    this.set(id, 'cancelled');
    return { ...t };
  }

  stop() { this.timers.forEach(clearTimeout); clearTimeout(this.offerTimer); }
}
