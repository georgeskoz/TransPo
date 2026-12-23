/**
 * Demo mode stand-in for the live feed, so the apps show the same screens without a server:
 * a driver going online gets an offer after a few seconds, and a rider's request is matched,
 * approached and completed on a timer.
 */
import type { LiveConnection, LiveHandlers, LiveServerMessage, LiveTrip, TripStatus } from './live';
import type { DeliveryProof, LatLng, ProofRequired, TrackingView } from './index';

interface DemoParcel { proof: ProofRequired; recipient: string; dropoff_address: string | null; size: 'small' | 'medium' | 'large' }

type Listener = (m: LiveServerMessage) => void;

export class DemoLive {
  private listeners = new Set<Listener>();
  private trips = new Map<string, LiveTrip & { pin?: string; requested_at?: string; picked_up_at?: string; recipient?: string }>();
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
    if (status === 'picked_up') { t.picked_up_at = new Date().toISOString(); if (t.parcel) t.parcel.picked_up_at = t.picked_up_at; }
    this.emit({ type: 'trip', trip: this.public(t) });
  }

  private public(t: LiveTrip & { pin?: string; requested_at?: string; picked_up_at?: string; recipient?: string }): LiveTrip {
    const { pin: _pin, requested_at: _r, picked_up_at: _p, recipient: _n, ...trip } = t;
    return { ...trip, parcel: trip.parcel ? { ...trip.parcel } : undefined };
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
        total_cents: parcel ? 1475 : 2854, payout_cents: parcel ? 1180 : 2283, rider_rating: { average: 4.8, count: 12 },
        ...(parcel ? {} : { rider_note: 'Porte 3, côté Rideau. J’ai une grosse valise.', extra_cargo: true }),
        parcel: parcel ? {
          size: 'small', is_express: false, proof_required: 'pin_or_photo', recipient_name: 'Marie', weight_kg: 2, contents: 'Documents', sender_confirmed_at: new Date().toISOString(),
          pickup_instructions: 'Comptoir du service à la clientèle, niveau 1', dropoff_instructions: 'Porte de côté, sonner deux fois',
          instructions: 'Porte de côté, sonner deux fois',
        } : undefined,
      };
      this.trips.set(id, { ...trip, pin: parcel ? '1234' : undefined });
      this.emit({ type: 'offer', trip, eta_sec: 240, batched: false, expires_at: Date.now() + 20_000, timeout_sec: 20 });
      this.offerTimer = setTimeout(() => {
        if (this.trips.get(id)?.status === 'requested') { this.trips.delete(id); this.emit({ type: 'offer_withdrawn', trip_id: id, reason: 'timeout' }); }
      }, 20_000);
    }, 3000 / this.speedup);
  }

  /** Driver demo: move a trip along. Parcels need a photo at each end, and the PIN 1234 when hand delivery was asked. */
  advance(id: string, status: TripStatus, proof: { pin?: string; photo_key?: string } = {}): LiveTrip {
    const t = this.trips.get(id);
    if (!t) throw new Error('trip_not_found');
    if (t.service_type === 'parcel' && status === 'picked_up' && !proof.photo_key) throw new Error('pickup_photo_required');
    if (t.service_type === 'parcel' && status === 'completed') {
      const rule = t.parcel?.proof_required ?? 'pin';
      const pin = rule !== 'photo' ? proof.pin : undefined;
      if (rule === 'pin' && !pin) throw new Error('delivery_pin_required');
      if (pin && pin !== t.pin) throw new Error('wrong_delivery_pin');
      if (!proof.photo_key) throw new Error('delivery_photo_required');
      this.deliver(t, pin ? 'pin' : 'photo');
    }
    this.set(id, status);
    return this.public(t);
  }

  private deliver(t: LiveTrip, method: 'pin' | 'photo') {
    if (t.parcel) Object.assign(t.parcel, { pod_method: method, delivered_at: new Date().toISOString() });
  }

  proof(id: string): DeliveryProof {
    const t = this.trips.get(id);
    if (!t?.parcel || !(t.picked_up_at || t.parcel.delivered_at)) throw new Error('not_delivered_yet');
    return { method: t.parcel.pod_method ?? null, delivered_at: t.parcel.delivered_at ?? null, picked_up_at: t.picked_up_at ?? null, photo_url: null, photo_expires_at: null, pickup_photo_url: null };
  }

  /** Sender confirms what is inside before the handover. */
  confirmParcel(id: string, contents: string): LiveTrip {
    const t = this.trips.get(id);
    if (!t?.parcel || !['matched', 'arrived'].includes(t.status)) throw new Error('trip_changed');
    Object.assign(t.parcel, { contents, sender_confirmed_at: new Date().toISOString() });
    this.set(id, t.status);
    return this.public(t);
  }

  /** Demo tracking page: the token is the trip id. */
  track(token: string): TrackingView {
    const t = this.trips.get(token);
    if (!t || t.service_type !== 'parcel') throw new Error('tracking_not_found');
    const s = t.status;
    const onTheWay = s === 'picked_up';
    return {
      status: s === 'requested' ? 'finding_courier' : s === 'matched' || s === 'arrived' ? 'courier_assigned' : onTheWay ? 'on_the_way'
        : s === 'completed' ? 'delivered' : s === 'cancelled' ? 'cancelled' : 'not_delivered',
      trip_status: s,
      parcel: { size: t.parcel?.size ?? 'small', is_express: !!t.parcel?.is_express },
      sender_first_name: null, recipient_first_name: t.recipient?.split(' ')[0] ?? null,
      dropoff_address: t.dropoff_address, dropoff: t.dropoff,
      courier_location: onTheWay ? t.driver_location ?? null : null, eta_sec: onTheWay ? 300 : null,
      proof_method: t.parcel?.pod_method ?? null,
      needs_pin: t.parcel?.proof_required !== 'photo' && !t.parcel?.delivered_at && s !== 'cancelled',
      timeline: { requested_at: t.requested_at ?? new Date().toISOString(), picked_up_at: t.picked_up_at ?? null, delivered_at: t.parcel?.delivered_at ?? null, cancelled_at: null },
    };
  }

  /** Rider demo: a driver accepts, drives over, picks up and completes on a timer. */
  riderRequested(trip: { id: string; service_type: 'taxi' | 'parcel'; total_cents: number }, pickup: LatLng, dropoff: LatLng, parcel?: DemoParcel, stops?: { lat: number; lng: number; address: string | null }[], group?: { id: string; seq: number; size: number }) {
    const start = { lat: pickup.lat - 0.012, lng: pickup.lng + 0.01 };
    this.trips.set(trip.id, {
      id: trip.id, service_type: trip.service_type, status: 'requested', driver_id: null, pickup, dropoff,
      pickup_address: null, dropoff_address: parcel?.dropoff_address ?? null, total_cents: trip.total_cents,
      requested_at: new Date().toISOString(), recipient: parcel?.recipient,
      ...(stops?.length ? { stops } : {}),
      ...(group ? { group } : {}),
      parcel: parcel ? { size: parcel.size, is_express: false, proof_required: parcel.proof, recipient_name: parcel.recipient } : undefined,
    });
    this.emit({ type: 'trip', trip: this.public(this.trips.get(trip.id)!) });
    this.later(3000, () => this.set(trip.id, 'matched', { driver_id: 'demo-driver', driver_location: start, driver_rating: { average: 4.9, count: 214 } }));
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
    // Taxi: the driver's meter runs during the ride and ends near the estimate.
    const meterAt = (i: number) => Math.round(trip.total_cents * (0.35 + 0.6 * (i / 5)));
    if (trip.service_type === 'taxi') {
      for (let i = 0; i <= 5; i++) {
        this.later(19_000 + i * 2000, () => {
          if (this.trips.get(trip.id)?.status !== 'in_progress') return;
          const meter = { distance_m: Math.round(1000 + i * 900), wait_seconds: i * 20, fare_cents: meterAt(i), at: Date.now() };
          this.trips.get(trip.id)!.meter = meter;
          this.emit({ type: 'meter', trip_id: trip.id, ...meter });
        });
      }
    }
    this.later(30_000, () => {
      const t = this.trips.get(trip.id);
      if (!t || !['in_progress', 'picked_up'].includes(t.status)) return;
      if (t.parcel) this.deliver(t, t.parcel.proof_required === 'photo' ? 'photo' : 'pin');
      // Demo riders pay by card: the final amount is charged and a tip can be added.
      const final = trip.service_type === 'taxi' ? meterAt(5) : trip.total_cents;
      this.set(trip.id, 'completed', { driver_location: dropoff, final_cents: final, tip_allowed: true });
    });
  }

  cancel(id: string): LiveTrip {
    const t = this.trips.get(id);
    if (!t || !['requested', 'matched', 'arrived'].includes(t.status)) throw new Error('invalid_transition');
    this.set(id, 'cancelled');
    return this.public(t);
  }

  /** Booked ride: new pickup time. */
  reschedule(id: string, at: string): LiveTrip {
    const t = this.trips.get(id);
    if (!t || t.status !== 'requested') throw new Error('invalid_transition');
    this.set(id, 'requested', { scheduled_for: at, booked: true });
    return this.public(t);
  }

  /** Rider changes the destination (taxi, before or during the ride). */
  changeDestination(id: string, dropoff: LatLng, address: string | null): LiveTrip {
    const t = this.trips.get(id);
    if (!t || !['requested', 'matched', 'arrived', 'in_progress'].includes(t.status)) throw new Error('trip_changed');
    this.set(id, t.status, { dropoff, dropoff_address: address });
    return this.public(this.trips.get(id)!);
  }

  /** Rider adds a stop (taxi, before or during the ride). */
  addStop(id: string, stop: { lat: number; lng: number; address: string | null }): LiveTrip {
    const t = this.trips.get(id);
    if (!t || !['requested', 'matched', 'arrived', 'in_progress'].includes(t.status)) throw new Error('trip_changed');
    this.set(id, t.status, { stops: [...(t.stops ?? []), stop] });
    return this.public(this.trips.get(id)!);
  }

  /** Late driver: a new one is "found" right away in the demo. */
  newDriver(id: string): LiveTrip {
    const t = this.trips.get(id);
    if (!t || t.status !== 'matched') throw new Error('invalid_transition');
    this.set(id, 'matched', { delay: undefined });
    return this.public(t);
  }

  stop() { this.timers.forEach(clearTimeout); clearTimeout(this.offerTimer); }
}
