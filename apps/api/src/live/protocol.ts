import { z } from 'zod';
import type { TripStatus } from '@transpo/dispatch';

export interface ParcelStopDetails { place?: 'house' | 'apartment' | 'office' | 'hotel' | 'other'; unit?: string; spot?: 'curb' | 'door' | 'leave' }

/**
 * Websocket protocol for GET /v1/live. JSON text frames, one message per frame.
 * The same shapes are exported from @transpo/client for the apps.
 */
/** A stop on the way: the driver lets the rider off or picks something up, then drives on. */
export interface TripStop { lat: number; lng: number; address: string | null }

/** Courier: one stop of their run, in the order to do them. */
export interface RouteStop { trip_id: string; kind: 'pickup' | 'dropoff' }

export interface LiveTrip {
  id: string;
  service_type: 'taxi' | 'parcel';
  status: TripStatus;
  driver_id: string | null;
  pickup: { lat: number; lng: number };
  dropoff: { lat: number; lng: number };
  pickup_address: string | null;
  dropoff_address: string | null;
  /** Taxi stops between pickup and drop-off, in order (absent = none). */
  stops?: TripStop[];
  total_cents: number;
  /** Rider: the estimate after a destination change or an added stop on the way. Absent = total_cents, as booked. */
  estimate_cents?: number;
  /** Driver messages only. */
  payout_cents?: number;
  /** Street hail: a passenger with no TransPo account, started by the driver from the Meter tab. Driver only. */
  street_hail?: boolean;
  /** Who cancelled, once the trip is cancelled. */
  cancelled_by?: 'rider' | 'driver' | 'staff' | 'system';
  /** Driver cancels: the reason (e.g. too_many_passengers, items_dont_fit, rider_no_show), so the rider knows what to do next. */
  cancel_reason?: string;
  /** Rider, status requested or unfulfilled: the driver who had accepted cancelled, and a new one is (or was) being looked for. */
  driver_cancelled?: boolean;
  /** Several taxis in one order: the order, this taxi's number (1..size) and how many taxis. */
  group?: { id: string; seq: number; size: number };
  /** Ordered for someone else: who rides. The driver also gets the phone number, to call or text them. */
  passenger_contact?: { name: string | null; phone: string | null };
  /** Taxi party size booked, when the rider gave one (5+ = larger vehicle). */
  /** The rider's note for the driver (taxi). */
  rider_note?: string;
  /** Taxi options the rider ticked. Absent = no. */
  has_pet?: boolean;
  extra_cargo?: boolean;
  /** With has_pet: its size (absent = not given, older app) and what it is, in the rider's words. */
  pet_size?: 'small' | 'medium' | 'large';
  pet_note?: string;
  passengers?: number;
  /** Billed to a company account (monthly invoice): the driver takes no payment. reference: rider side only. */
  billed_to?: { name: string; reference?: string | null };
  /** Taxi booked in cash: the rider pays the driver at the end (no card, no in-app tip). */
  pay_cash?: boolean;
  /**
   * Driver on the way and late (see packages/dispatch/src/pickup-rules.ts): level 1 past the first
   * threshold (12 min), 2 past the second (15 min). The rider may take another driver or cancel at no charge.
   */
  delay?: { level: 1 | 2; since: string | null };
  /** Booked ride: pickup time, the arrival the rider asked for, and booked = still waiting for its dispatch time. */
  scheduled_for?: string;
  arrive_by?: string;
  booked?: boolean;
  /** Once the driver tapped "Arrived": when, and when the no-show wait ends (driver may then tap No-show). */
  arrived_at?: string;
  no_show_at?: string;
  parcel?: {
    /** Tier the parcel was priced and dispatched at (weight can raise the size the sender picked). */
    size: 'small' | 'medium' | 'large';
    is_express: boolean;
    /** Over 30 kg. */
    heavy?: boolean;
    /** What the courier must collect to finish. */
    proof_required: 'pin' | 'photo' | 'pin_or_photo';
    /** What the sender says is inside, once they confirmed the handover. */
    contents?: string | null;
    sender_confirmed_at?: string;
    /** Pickup confirmed by the courier. */
    picked_up_at?: string;
    weight_kg?: number;
    /** Boxes in this delivery, and the code written on each ("K7P4 1/3"). */
    boxes?: number;
    label_code?: string | null;
    recipient_name?: string | null;
    /** Once delivered. */
    pod_method?: 'pin' | 'photo' | null;
    delivered_at?: string;
    /** Driver only: what kind of place each end is, the unit, and where the hand-over happens. */
    pickup_details?: ParcelStopDetails;
    dropoff_details?: ParcelStopDetails;
    /** Driver only, once the trip is theirs: who to call at the stop they are heading to. */
    contact?: { name: string | null; phone: string | null };
    /** Driver messages only. */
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
  /**
   * Taxi trip chaining: matched to a driver who is still finishing another ride nearby. The driver
   * can't mark "arrived" until that drop-off is done; the rider is told the driver is finishing a trip.
   */
  queued?: boolean;
  /** Out-of-city dispatch charge added to the fare (before tax as the meter), once matched; absent = none. */
  dispatch_charge_cents?: number;
  /** Rider messages only, once a driver is assigned. */
  driver_location?: { lat: number; lng: number } | null;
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
  /** Rider, while the driver is on the way: seconds to the pickup (also in every driver_location message). */
  eta_sec?: number | null;
  /** Rider, parcels: stops the courier makes before this one (other customers' parcels). Absent = none. */
  stops_before?: number;
  /** Status unfulfilled: why nobody took it (no driver online, none nearby, all busy, nobody answered, area closed). */
  unfulfilled_reason?: 'area_closed' | 'no_drivers_online' | 'no_drivers_nearby' | 'drivers_busy' | 'no_answer';
}

export type ServerMessage =
  | { type: 'hello'; role: 'driver' | 'rider'; trips: LiveTrip[]; route?: RouteStop[] }
  /** Courier: the stops left on their run, next one first (sent whenever it changes). */
  | { type: 'route'; stops: RouteStop[] }
  /** chained: the driver has a passenger aboard and would take this ride right after that drop-off. */
  /** expires_in_ms: time left when sent, so a phone whose clock differs from the server's still counts the full time. */
  | { type: 'offer'; trip: LiveTrip; eta_sec: number; batched: boolean; chained?: boolean; expires_at: number; expires_in_ms?: number; timeout_sec: number }
  | { type: 'offer_withdrawn'; trip_id: string; reason: 'timeout' | 'trip_cancelled' | 'disconnected' | 'taken' }
  | { type: 'trip'; trip: LiveTrip }
  | { type: 'driver_location'; trip_id: string; lat: number; lng: number; heading: number | null; eta_sec: number | null; stops_before?: number }
  /** Rider: the running meter of their taxi, relayed from the driver app (at most every few seconds). */
  | { type: 'meter'; trip_id: string; distance_m: number; wait_seconds: number; fare_cents: number; at: number; paused?: boolean }
  | { type: 'error'; error: string }
  | { type: 'pong' };

export const ClientMessage = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('location'), lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180),
    heading: z.number().min(0).max(360).nullish(), speed_kmh: z.number().min(0).max(300).nullish(), accuracy_m: z.number().min(0).nullish(),
  }),
  /** The driver app went to the background or came back: offers go by push while it is away. */
  z.object({ type: z.literal('app_state'), state: z.enum(['active', 'background']) }),
  z.object({ type: z.literal('offer_response'), trip_id: z.string(), accept: z.boolean() }),
  /** Driver app: the running meter while a taxi ride is in progress, for the rider's screen. */
  z.object({
    type: z.literal('meter'), trip_id: z.string(), distance_m: z.number().min(0).max(1_000_000),
    wait_seconds: z.number().min(0).max(86_400), fare_cents: z.number().int().min(0).max(1_000_000),
    /** The driver paused the meter. */
    paused: z.boolean().optional(),
  }),
  z.object({ type: z.literal('ping') }),
]);
export type ClientMessage = z.infer<typeof ClientMessage>;
