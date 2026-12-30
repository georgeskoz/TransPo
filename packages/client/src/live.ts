/**
 * Live feed for the apps: one websocket to GET /v1/live that carries offers, trip status and
 * driver positions. Reconnects with backoff; the server re-sends active trips on every connect.
 */
import type { LatLng, ParcelStopDetails, ServiceType, Trip } from './index';
import type { PetSize } from './pets';

export type TripStatus = Trip['status'];

/** A stop on the way, between pickup and drop-off. */
export interface TripStop { lat: number; lng: number; address: string | null }

/** Courier: one stop of their run of parcels, in the order to do them. */
export interface RouteStop { trip_id: string; kind: 'pickup' | 'dropoff' }

export interface LiveTrip {
  id: string;
  service_type: ServiceType;
  status: TripStatus;
  driver_id: string | null;
  pickup: LatLng;
  dropoff: LatLng;
  pickup_address: string | null;
  dropoff_address: string | null;
  /** Taxi stops between pickup and drop-off, in order (absent = none). */
  stops?: TripStop[];
  total_cents: number;
  /** Rider: the estimate after a destination change or an added stop on the way. Absent = total_cents, as booked. */
  estimate_cents?: number;
  payout_cents?: number;
  /** Street hail: a passenger with no TransPo account, started by the driver from the Meter tab. Driver only. */
  street_hail?: boolean;
  /** Who cancelled, once the trip is cancelled. */
  cancelled_by?: 'rider' | 'driver' | 'staff' | 'system' | null;
  parcel?: {
    /** Tier the parcel is priced and carried at (weight can raise the size the sender picked). */
    size: 'small' | 'medium' | 'large';
    is_express: boolean;
    heavy?: boolean;
    weight_kg?: number;
    /** Boxes in this delivery, and the code written on each ("K7P4 1/3"). Absent from older servers. */
    boxes?: number;
    label_code?: string | null;
    recipient_name?: string | null;
    /** What the sender says is inside, once they confirmed the handover. */
    contents?: string | null;
    sender_confirmed_at?: string;
    /** Pickup confirmed by the courier. */
    picked_up_at?: string;
    /** What the courier must collect to finish, with the photo of the parcel. */
    proof_required?: 'pin' | 'photo' | 'pin_or_photo';
    pod_method?: 'pin' | 'photo' | null;
    delivered_at?: string;
    /** Driver only: what kind of place each end is, the unit, and where the hand-over happens. */
    pickup_details?: ParcelStopDetails;
    dropoff_details?: ParcelStopDetails;
    /** Driver only, once the trip is theirs: who to call at the stop they are heading to. */
    contact?: { name: string | null; phone: string | null };
    /** Driver only. */
    pickup_instructions?: string | null;
    dropoff_instructions?: string | null;
    /** @deprecated same as dropoff_instructions. */
    instructions?: string | null;
  };
  /** Once a driver is assigned: their ID (fleet / roof-light number, shown as "#07"). */
  driver_number?: number;
  /** Rider messages, once a driver is assigned: the driver's average (one decimal; null until 3 ratings). */
  driver_rating?: { average: number | null; count: number };
  /** Driver messages: the customer's average (one decimal; null until 3 ratings). Never sent to riders. */
  rider_rating?: { average: number | null; count: number };
  /** Taxi trip chaining: the driver is finishing another ride nearby and comes right after that drop-off. */
  queued?: boolean;
  /** Out-of-city dispatch charge added to this ride (the driver comes from another city). Absent = none. */
  dispatch_charge_cents?: number;
  /** Driver cancels: why (e.g. too_many_passengers, items_dont_fit), so the rider knows what to do next. */
  cancel_reason?: string;
  /** Rider, status requested or unfulfilled: the driver who had accepted cancelled, and a new one is (or was) being looked for. */
  driver_cancelled?: boolean;
  /** Taxi party size booked (5+ = larger vehicle). */
  /** Several taxis in one order: the order, this taxi's number (1..size) and how many taxis. */
  group?: { id: string; seq: number; size: number };
  /** Ordered for someone else: who rides. The driver also gets the phone number, to call or text them. */
  passenger_contact?: { name: string | null; phone: string | null };
  passengers?: number;
  /** The rider's note for the driver (taxi), shown on the offer and the trip. */
  rider_note?: string | null;
  /** Taxi options the rider ticked. Absent = no. */
  has_pet?: boolean;
  extra_cargo?: boolean;
  /** With has_pet: its size (absent = not given) and what it is, in the rider's words. */
  pet_size?: PetSize;
  pet_note?: string;
  /** Billed to a company account (monthly invoice): the driver takes no payment. reference: rider side only. */
  billed_to?: { name: string; reference?: string | null };
  /** Taxi booked in cash: the rider pays the driver at the end (no card, no in-app tip). */
  pay_cash?: boolean;
  /** Driver on the way and late: level 1 past the first threshold (12 min), 2 past the second (15 min). */
  delay?: { level: 1 | 2; since: string | null };
  /** Booked ride: pickup time, the arrival asked for, and booked = waiting for its dispatch time (not searching yet). */
  scheduled_for?: string;
  arrive_by?: string;
  booked?: boolean;
  /** After "Arrived": when, and when the no-show wait ends. */
  arrived_at?: string;
  no_show_at?: string;
  driver_location?: LatLng | null;
  /** Degrees clockwise from north, when the driver's phone reports it. */
  driver_heading?: number | null;
  /** Where the driver has been during this trip (built from live positions, or GET /v1/trips/:id/path). */
  driver_trail?: LatLng[];
  /** Taxi in progress: the driver's running meter, as their app shows it (taxes included where the tariff is). */
  meter?: LiveMeter;
  /** Rider, once completed: what was charged (taxi: the meter), and whether an in-app tip can be added (fare paid by card, no tip yet). */
  final_cents?: number | null;
  tip_allowed?: boolean;
  /** Rider, once a driver is assigned: their name, photo and car (plate, make, model, colour). */
  driver?: {
    first_name: string | null;
    /** First name and last initial, e.g. "Marc T.". */
    name?: string | null;
    /** Signed link to the driver's photo (a path on the API with the local file store). */
    photo_url?: string | null;
    vehicle: { make: string; model: string; colour: string | null; plate: string } | null;
  };
  /** Rider, while the driver is on the way: seconds to the pickup (updated by driver_location messages). */
  eta_sec?: number | null;
  /** Rider, parcels: other customers' stops the courier makes before this one. Absent = none. */
  stops_before?: number;
  /** Status unfulfilled: why nobody took it. */
  unfulfilled_reason?: UnfulfilledReason;
}

export type UnfulfilledReason = 'area_closed' | 'no_drivers_online' | 'no_drivers_nearby' | 'drivers_busy' | 'no_answer';

/** A running taxi meter. `at` is epoch ms. */
export interface LiveMeter { distance_m: number; wait_seconds: number; fare_cents: number; at: number; /** The driver paused the meter: nothing is counted. */ paused?: boolean }

/** One GPS fix from the driver's phone. `timestamp` is epoch ms. */
export interface LocationFix extends LatLng { heading?: number | null; speed_kmh?: number | null; accuracy_m?: number | null; timestamp?: number }

export type LiveServerMessage =
  | { type: 'hello'; role: 'driver' | 'rider'; trips: LiveTrip[]; route?: RouteStop[] }
  /** Courier: the stops left on their run, next one first (sent whenever it changes). */
  | { type: 'route'; stops: RouteStop[] }
  /** chained: the driver has a passenger aboard and would take this ride right after that drop-off. */
  /** expires_in_ms: time left when sent, so a phone whose clock differs from the server's still counts the full time. */
  | { type: 'offer'; trip: LiveTrip; eta_sec: number; batched: boolean; chained?: boolean; expires_at: number; expires_in_ms?: number; timeout_sec: number }
  | { type: 'offer_withdrawn'; trip_id: string; reason: 'timeout' | 'trip_cancelled' | 'disconnected' | 'taken' }
  | { type: 'trip'; trip: LiveTrip }
  | { type: 'driver_location'; trip_id: string; lat: number; lng: number; heading?: number | null; eta_sec: number | null; stops_before?: number }
  /** Rider: the running meter of their taxi, a few times a minute while the ride is in progress. */
  | ({ type: 'meter'; trip_id: string } & LiveMeter)
  | { type: 'error'; error: string }
  | { type: 'pong' };

export type LiveClientMessage =
  | { type: 'location'; lat: number; lng: number; heading?: number | null; speed_kmh?: number | null; accuracy_m?: number | null }
  /** Driver app: offers go by push while the app is in the background. */
  | { type: 'app_state'; state: 'active' | 'background' }
  | { type: 'offer_response'; trip_id: string; accept: boolean }
  /** Driver app: the running meter, relayed to the rider. */
  | { type: 'meter'; trip_id: string; distance_m: number; wait_seconds: number; fare_cents: number; paused?: boolean }
  | { type: 'ping' };

export interface LiveConnection {
  send(msg: LiveClientMessage): void;
  close(): void;
}

export interface LiveHandlers {
  onMessage: (msg: LiveServerMessage) => void;
  onConnection?: (connected: boolean) => void;
}

type WS = { readyState: number; send(d: string): void; close(): void; onopen: unknown; onclose: unknown; onmessage: unknown; onerror: unknown };
type WSCtor = new (url: string, protocols?: string[]) => WS;

/** Subprotocol the API answers with. The access token rides as a second one, `bearer.<jwt>`. */
export const LIVE_PROTOCOL = 'transpo.v1';

export function connectLive(
  opts: { baseUrl: string; role: 'driver' | 'rider'; getToken: () => Promise<string | undefined>; WebSocketImpl?: WSCtor } & LiveHandlers,
): LiveConnection {
  const Impl = opts.WebSocketImpl ?? (globalThis as unknown as { WebSocket: WSCtor }).WebSocket;
  // Browsers can't set headers on a websocket, so the token goes in Sec-WebSocket-Protocol
  // (kept out of URLs and access logs).
  const url = `${opts.baseUrl.replace(/\/$/, '').replace(/^http/, 'ws')}/v1/live?role=${opts.role}`;
  let ws: WS | null = null;
  let closed = false;
  let delay = 1000;
  let ping: ReturnType<typeof setInterval> | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const outbox: string[] = [];

  const open = async () => {
    if (closed) return;
    const token = await opts.getToken().catch(() => undefined);
    if (closed) return;
    if (!token) {
      opts.onMessage({ type: 'error', error: 'unauthenticated' });
      retry = setTimeout(() => void open(), (delay = Math.min(delay * 2, 15_000)));
      return;
    }
    const sock = new Impl(url, [LIVE_PROTOCOL, `bearer.${token}`]);
    ws = sock;
    sock.onopen = () => {
      delay = 1000;
      opts.onConnection?.(true);
      outbox.splice(0).forEach((m) => sock.send(m));
      ping = setInterval(() => sock.readyState === 1 && sock.send(JSON.stringify({ type: 'ping' })), 25_000);
    };
    sock.onmessage = (e: { data: unknown }) => {
      try { opts.onMessage(JSON.parse(String(e.data))); } catch { /* ignore malformed frames */ }
    };
    sock.onclose = () => {
      clearInterval(ping);
      opts.onConnection?.(false);
      if (closed) return;
      retry = setTimeout(() => void open(), delay);
      delay = Math.min(delay * 2, 15_000);
    };
    sock.onerror = () => { /* onclose follows */ };
  };
  void open();

  return {
    send(msg) {
      const data = JSON.stringify(msg);
      if (ws?.readyState === 1) ws.send(data);
      else if (msg.type !== 'location') outbox.push(data); // stale positions are not worth replaying
    },
    close() {
      closed = true;
      clearTimeout(retry);
      clearInterval(ping);
      ws?.close();
    },
  };
}

/** Apply a server message to a list of trips (newest first). Shared by both apps. */
export function applyTripMessage(trips: LiveTrip[], msg: LiveServerMessage): LiveTrip[] {
  if (msg.type === 'hello') {
    const ids = new Set(msg.trips.map((t) => t.id));
    const prev = new Map(trips.map((t) => [t.id, t]));
    // Keep the trail drawn so far across reconnects.
    return [...msg.trips.map((t) => ({ ...t, driver_trail: prev.get(t.id)?.driver_trail })), ...trips.filter((t) => !ids.has(t.id))];
  }
  if (msg.type === 'trip') {
    // queued, stops_before, dispatch_charge_cents, delay, driver_cancelled and the no-show clock are only sent while they apply: a message without them clears them.
    return trips.some((t) => t.id === msg.trip.id) ? trips.map((t) => (t.id === msg.trip.id ? {
      ...t, ...msg.trip, queued: msg.trip.queued, stops_before: msg.trip.stops_before, dispatch_charge_cents: msg.trip.dispatch_charge_cents,
      delay: msg.trip.delay, arrived_at: msg.trip.arrived_at, no_show_at: msg.trip.no_show_at, booked: msg.trip.booked,
      driver_cancelled: msg.trip.driver_cancelled,
    } : t)) : [msg.trip, ...trips];
  }
  if (msg.type === 'driver_location') {
    const at = { lat: msg.lat, lng: msg.lng };
    return trips.map((t) => (t.id === msg.trip_id
      ? { ...t, driver_location: at, driver_heading: msg.heading ?? t.driver_heading ?? null, driver_trail: appendTrail(t.driver_trail ?? [], at), eta_sec: msg.eta_sec ?? t.eta_sec ?? null, stops_before: msg.stops_before }
      : t));
  }
  if (msg.type === 'meter') {
    const { type: _t, trip_id, ...meter } = msg;
    return trips.map((t) => (t.id === trip_id ? { ...t, meter } : t));
  }
  return trips;
}

/** One stop of a courier's run, with its parcel. */
export interface RunStop extends RouteStop { trip: LiveTrip }

/**
 * The courier's stops left, next one first: the server's order, limited to parcels still under way.
 * Stops the server hasn't ordered (yet) come last, a pickup before its drop-off.
 */
export function runStops(trips: LiveTrip[], route: RouteStop[] = []): RunStop[] {
  const key = (s: RouteStop) => `${s.trip_id}:${s.kind}`;
  const left = new Map<string, RunStop>();
  for (const trip of trips) {
    if (trip.service_type !== 'parcel' || !['matched', 'arrived', 'picked_up'].includes(trip.status)) continue;
    const stops: RouteStop['kind'][] = trip.status === 'picked_up' ? ['dropoff'] : ['pickup', 'dropoff'];
    for (const kind of stops) left.set(key({ trip_id: trip.id, kind }), { trip_id: trip.id, kind, trip });
  }
  const out: RunStop[] = [];
  for (const s of route) { const hit = left.get(key(s)); if (hit) { out.push(hit); left.delete(key(s)); } }
  return [...out, ...left.values()];
}

export const ACTIVE: TripStatus[] = ['requested', 'matched', 'arrived', 'in_progress', 'picked_up'];
export const isActive = (t: { status: TripStatus }) => ACTIVE.includes(t.status);

/** Rider: the driver cancelled this trip, for good or with another driver being looked for. */
export const driverCancelled = (t: Pick<LiveTrip, 'status' | 'cancelled_by' | 'driver_cancelled'>): boolean =>
  (t.status === 'cancelled' && t.cancelled_by === 'driver') || ((t.status === 'requested' || t.status === 'unfulfilled') && !!t.driver_cancelled);

/** Rider: the trip belongs on screen: under way, or over with something to see (receipt and rating, or a driver's cancel). */
export const onRiderScreen = (t: Pick<LiveTrip, 'status' | 'cancelled_by' | 'driver_cancelled'>): boolean =>
  isActive(t) || t.status === 'completed' || driverCancelled(t);

/** The driver's next step for a trip, or null when there is none. */
export function nextStep(t: Pick<LiveTrip, 'service_type' | 'status'>): 'arrived' | 'in_progress' | 'picked_up' | 'completed' | null {
  switch (t.status) {
    case 'matched': return 'arrived';
    case 'arrived': return t.service_type === 'taxi' ? 'in_progress' : 'picked_up';
    case 'in_progress': case 'picked_up': return 'completed';
    default: return null;
  }
}

const toRad = (d: number) => (d * Math.PI) / 180;
function metres(a: LatLng, b: LatLng) {
  const x = toRad(b.lng - a.lng) * Math.cos(toRad((a.lat + b.lat) / 2));
  return Math.hypot(x, toRad(b.lat - a.lat)) * 6_371_000;
}

/** Add a position to a trail, skipping jitter under `minM` metres and keeping the last `max` points. */
export function appendTrail(trail: LatLng[], at: LatLng, minM = 10, max = 500): LatLng[] {
  const last = trail[trail.length - 1];
  if (last && metres(last, at) < minM) return trail;
  const next = [...trail, at];
  return next.length > max ? next.slice(next.length - max) : next;
}

/** Merge a trail fetched from the server with points received live since (server first, deduplicated by time order). */
export function mergeTrail(server: LatLng[], live: LatLng[] = []): LatLng[] {
  return live.reduce((t, p) => appendTrail(t, p), server.slice(-500));
}
