/**
 * Live feed for the apps: one websocket to GET /v1/live that carries offers, trip status and
 * driver positions. Reconnects with backoff; the server re-sends active trips on every connect.
 */
import type { LatLng, ServiceType, Trip } from './index';

export type TripStatus = Trip['status'];

export interface LiveTrip {
  id: string;
  service_type: ServiceType;
  status: TripStatus;
  driver_id: string | null;
  pickup: LatLng;
  dropoff: LatLng;
  pickup_address: string | null;
  dropoff_address: string | null;
  total_cents: number;
  payout_cents?: number;
  parcel?: {
    /** Tier the parcel is priced and carried at (weight can raise the size the sender picked). */
    size: 'small' | 'medium' | 'large';
    is_express: boolean;
    heavy?: boolean;
    /** What the courier must collect to finish. */
    proof_required?: 'pin' | 'photo' | 'pin_or_photo';
    pod_method?: 'pin' | 'photo' | null;
    delivered_at?: string;
    /** Driver only. */
    recipient_name?: string | null;
    pickup_instructions?: string | null;
    dropoff_instructions?: string | null;
    /** @deprecated same as dropoff_instructions. */
    instructions?: string | null;
  };
  driver_location?: LatLng | null;
}

export type LiveServerMessage =
  | { type: 'hello'; role: 'driver' | 'rider'; trips: LiveTrip[] }
  | { type: 'offer'; trip: LiveTrip; eta_sec: number; batched: boolean; expires_at: number; timeout_sec: number }
  | { type: 'offer_withdrawn'; trip_id: string; reason: 'timeout' | 'trip_cancelled' | 'disconnected' }
  | { type: 'trip'; trip: LiveTrip }
  | { type: 'driver_location'; trip_id: string; lat: number; lng: number; eta_sec: number | null }
  | { type: 'error'; error: string }
  | { type: 'pong' };

export type LiveClientMessage =
  | { type: 'location'; lat: number; lng: number; heading?: number; speed_kmh?: number }
  | { type: 'offer_response'; trip_id: string; accept: boolean }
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
    return [...msg.trips, ...trips.filter((t) => !ids.has(t.id))];
  }
  if (msg.type === 'trip') {
    return trips.some((t) => t.id === msg.trip.id) ? trips.map((t) => (t.id === msg.trip.id ? { ...t, ...msg.trip } : t)) : [msg.trip, ...trips];
  }
  if (msg.type === 'driver_location') {
    return trips.map((t) => (t.id === msg.trip_id ? { ...t, driver_location: { lat: msg.lat, lng: msg.lng } } : t));
  }
  return trips;
}

export const ACTIVE: TripStatus[] = ['requested', 'matched', 'arrived', 'in_progress', 'picked_up'];
export const isActive = (t: { status: TripStatus }) => ACTIVE.includes(t.status);

/** The driver's next step for a trip, or null when there is none. */
export function nextStep(t: Pick<LiveTrip, 'service_type' | 'status'>): 'arrived' | 'in_progress' | 'picked_up' | 'completed' | null {
  switch (t.status) {
    case 'matched': return 'arrived';
    case 'arrived': return t.service_type === 'taxi' ? 'in_progress' : 'picked_up';
    case 'in_progress': case 'picked_up': return 'completed';
    default: return null;
  }
}
