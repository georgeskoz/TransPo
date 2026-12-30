import { passengerStatusText } from '../passenger-texts';
import type pg from 'pg';
import {
  CHAIN_RADIUS_MAX, CHAIN_RADIUS_MIN, DEFAULT_CONFIG, chainDropoff, haversineM, noShowAllowedAt, offerFleetWide, ringsFor, canCarry, SEARCH_RADIUS_MIN, SEARCH_RADIUS_MAX, pickupRules, seatsNeeded, fitsParty, OFFER_TIMEOUT_MAX, OFFER_TIMEOUT_MIN, dispatchParcel, dispatchTaxi, taxiLicensingFromEnv, taxiPermitRules,
  type DispatchConfig, type DispatchRequest, type DriverState, type TaxiLicensingConfig, type DispatchOutcome, type DriverStateStore,
} from '@transpo/dispatch';
import { allPermitsVerified } from '@transpo/onboarding';
import type { Repo } from '../repo';
import { bundledSchema } from '../schemas';
import { VEHICLE_CAPACITY, type DriverProfileState, type LiveHub } from './hub';

/** Price line code of the out-of-city dispatch charge (labels in packages/pricing/src/labels.ts). */
export const OUT_OF_CITY_CODE = 'OUT_OF_CITY_DISPATCH';

export interface DispatchCharge {
  code: typeof OUT_OF_CITY_CODE; label: string; amount_cents: number;
  origin_city: string | null; pickup_city: string | null; dropoff_city: string | null;
}

/**
 * The out-of-city rule (as Mr. Kozah described the Quebec practice): dispatched from another city to the
 * pickup, and the ride doesn't end back in the driver's city. null = outside every municipality on file.
 */
export function outOfCity(origin: string | null, pickup: string | null, dropoff: string | null): boolean {
  return pickup !== origin && dropoff !== origin;
}

/** Longest a dispatch can run (rounds x offers); the shared lease expires after it if an instance dies. */
const DISPATCH_LEASE_MS = 20 * 60_000;
/** After the last round, how long a trip keeps waiting while a driver it could go to is answering another offer. */
const HOLD_MAX_MS = 3 * 60_000;
/** Fallback re-check during that wait; normally the driver's answer wakes the trip at once. */
const HOLD_RECHECK_MS = 15_000;
/** Onboarding form chains whose permits a test driver gets (Quebec, Ottawa; TAXI_CLOSED_AREAS still applies). */
const TEST_DRIVER_MARKETS = [['CA-QC', 'CA'], ['CA-ON-OTTAWA', 'CA-ON', 'CA']];
import type { LiveTrip } from './protocol';
import { toE164, type DropoffDetails, type PickupDetails } from '../parcels';
import { parcelUnits } from '@transpo/pricing';
import { driverRatingSql, publicRating, riderRatingSql } from '../ratings';
import { shortNameSql } from '../ride-records';

/** What the rider is told when nobody took the request. */
export type UnfulfilledReason = 'area_closed' | 'no_drivers_online' | 'no_drivers_nearby' | 'drivers_busy' | 'no_answer';

/** Staff view: why one online driver got no offer (or that they did and let it go). */
export interface DriverDiagnosis {
  driver_id: string;
  driver_number: number | null;
  name: string | null;
  issue: 'offered_no_answer' | 'not_approved' | 'taxi_not_approved' | 'inspection_missing' | 'parcel_not_allowed' | 'wrong_mode'
    | 'no_permit' | 'too_few_seats' | 'rider_rating' | 'no_pets' | 'pet_too_large' | 'no_extra_cargo' | 'no_cash' | 'no_gps' | 'gps_stale' | 'busy' | 'too_far' | 'eligible';
  distance_m?: number;
  /** Seconds since the last GPS fix or app keep-alive. */
  seen_sec_ago?: number;
}

/** Why a driver's Preferences keep a taxi ride away from them. */
export type OptedOut = Extract<DriverDiagnosis['issue'], 'no_pets' | 'pet_too_large' | 'no_extra_cargo' | 'no_cash'>;

export interface DispatchDiagnosis { reason: UnfulfilledReason; drivers: DriverDiagnosis[]; at: string }

export interface DispatcherOptions {
  config?: Partial<DispatchConfig>;
  /** Matching rounds before a trip is marked unfulfilled. */
  rounds?: number;
  /** Longest pause between rounds (a driver freed by another trip ends it at once), so drivers coming online or finishing a trip get a chance. */
  retryDelayMs?: number;
  /** Called when nobody took the trip (e.g. to release the rider's card hold). */
  onUnfulfilled?: (tripId: string) => void;
  /** Signed links to driver photos, for the rider. */
  photos?: { url(key: string | null | undefined): Promise<string | null> };
  /** Which sides allow booked return pickups by cross-border taxis. Default: TAXI_RETURN_PICKUP. */
  licensing?: TaxiLicensingConfig;
}

export interface TripRow {
  id: string; service_type: 'taxi' | 'parcel'; status: LiveTrip['status'];
  /** Empty for a street hail (no TransPo account): nothing goes to a rider. */
  customer_id: string; driver_id: string | null;
  street_hail?: boolean;
  pickup_lat: number; pickup_lng: number; dropoff_lat: number; dropoff_lng: number;
  pickup_address: string | null; dropoff_address: string | null; total_cents: number; payout_cents: number | null;
  /** Taxi stops in order (JSON). */
  stops?: { lat: number; lng: number; address: string | null }[] | null;
  /** Estimate after the rider's last destination change or added stop (null = as booked). */
  new_estimate_cents?: number | null;
  parcel_size: 'small' | 'medium' | 'large' | null; is_express: boolean | null; recipient_name: string | null; instructions: string | null;
  pickup_instructions: string | null; proof_required: 'pin' | 'photo' | 'pin_or_photo' | null; is_heavy: boolean | null;
  pod_method: 'pin' | 'photo' | null; delivered_at: Date | null;
  /** Parcel handover: weight booked, the sender's confirmation, and the pickup time. */
  /** Boxes, the size of each as the sender picked it, and the code written on them. */
  boxes?: number | null; box_size?: 'small' | 'medium' | 'large' | null; label_code?: string | null;
  pickup_details?: PickupDetails | null; dropoff_details?: DropoffDetails | null; recipient_phone?: string | null;
  weight_kg?: number | string | null; contents?: string | null; sender_confirmed_at?: Date | null; picked_up_at?: Date | null;
  charged_cents: number | null; fare_status: string | null; has_tip: boolean;
  /** {average, count}: the driver's (shown to the rider) and the customer's (shown to the driver). */
  driver_rating?: { average: number | string | null; count: number | string } | null;
  rider_rating?: { average: number | string | null; count: number | string } | null;
  /** The assigned driver's ID (fleet / roof-light number). */
  driver_number?: number | null;
  cancelled_by?: 'rider' | 'driver' | 'staff' | 'system' | null;
  /** Taxi chaining: matched while the driver still has another passenger aboard. */
  queued?: boolean;
  /** Out-of-city dispatch charge applied at matching, if any. */
  dispatch_charge?: DispatchCharge | null;
  /** Taxi party size booked (null = standard party). */
  passengers?: number | null;
  /** Late-driver flag (0-2) and the no-show clock, see pickup-rules.ts. */
  delay_level?: number;
  transit_started_at?: Date | null;
  arrived_at?: Date | null;
  /** Market pickup rules the trip was booked under (raw JSON; read with pickupRules()). */
  pickup_rules?: Record<string, unknown> | null;
  /** Latest cancel reason, once cancelled. */
  cancel_reason?: string | null;
  /** The last driver cancelled and the trip went back to dispatch (status requested or unfulfilled). */
  driver_cancelled?: boolean | null;
  /** Why nobody took it (status unfulfilled). */
  unfulfilled_reason?: UnfulfilledReason | null;
  /** The assigned driver as the rider sees them: first name and car. */
  driver_first_name?: string | null;
  /** First name and last initial ("Marc T."), and the stored photo. */
  driver_name?: string | null;
  driver_photo_key?: string | null;
  vehicle_make?: string | null; vehicle_model?: string | null; vehicle_colour?: string | null; vehicle_plate?: string | null;
  /** Booked ride: pickup time, arrival asked for, and whether dispatch has started. */
  scheduled_for?: Date | null;
  arrive_by?: Date | null;
  dispatched_at?: Date | null;
  /** Several taxis in one order: the order id, this taxi's number (1..N) and how many taxis. */
  group_id?: string | null;
  group_seq?: number | null;
  group_size?: number | null;
  /** Ordered for someone else: who rides (the driver calls this number). */
  passenger_name?: string | null;
  passenger_phone?: string | null;
  /** The rider's note for the driver. */
  rider_note?: string | null;
  /** Taxi options the rider ticked. */
  has_pet?: boolean;
  extra_cargo?: boolean;
  pet_size?: 'small' | 'medium' | 'large' | null;
  pet_note?: string | null;
  /** The market's brand name (texts to the passenger). */
  brand_name?: string | null;
  /** Ride billed to a company account (no card, no cash) and the company's reference. */
  business_name?: string | null;
  business_reference?: string | null;
  /** Booked in cash (or, once completed, paid in cash): the driver collects the fare. */
  pay_cash?: boolean;
}

/**
 * Columns reset whenever a driver is (re)assigned: the late clock starts now, unless the driver is
 * still finishing a ride (chained), when it starts at that drop-off.
 */
export const matchedSql = (chained: boolean) =>
  `matched_at = now(), transit_started_at = ${chained ? 'NULL' : 'now()'}, arrived_at = NULL, delay_level = 0, delay_flagged_at = NULL`;

/** What a parcel trip adds to a courier's load (room it takes, express). */
export const parcelLoad = (r: Pick<TripRow, 'service_type' | 'parcel_size' | 'box_size' | 'boxes' | 'is_express'>) => (r.service_type === 'parcel'
  ? { parcel_size: r.parcel_size, parcel_units: parcelUnits({ size: r.box_size ?? r.parcel_size ?? 'small', tier: r.parcel_size ?? 'small', boxes: r.boxes }), is_express: !!r.is_express }
  : {});

const TRIP_SQL = `
  SELECT t.id, t.service_type, t.status, COALESCE(t.customer_id::text, '') AS customer_id, t.driver_id, t.street_hail,
         ST_Y(t.pickup_point::geometry) AS pickup_lat, ST_X(t.pickup_point::geometry) AS pickup_lng,
         ST_Y(t.dropoff_point::geometry) AS dropoff_lat, ST_X(t.dropoff_point::geometry) AS dropoff_lng,
         t.pickup_address, t.dropoff_address, t.stops, t.total_cents,
         (t.destination_changes->-1->>'estimate_cents')::int AS new_estimate_cents,
         (t.quote->'driver_payout'->>'net_to_driver_cents')::int AS payout_cents,
         COALESCE(p.tier, p.size) AS parcel_size, p.is_express, p.recipient_name, p.instructions,
         p.pickup_instructions, p.proof_required, p.is_heavy, p.pod_method, p.delivered_at,
         p.pickup_details, p.dropoff_details, p.recipient_phone,
         p.weight_kg, p.boxes, p.size AS box_size, p.label_code, p.contents, p.sender_confirmed_at, p.picked_up_at,
         t.charged_cents, t.cancelled_by, t.dispatch_charge, t.passengers, t.delay_level, t.transit_started_at, t.arrived_at,
         t.scheduled_for, t.arrive_by, t.dispatched_at,
         t.group_id, t.group_seq, t.passenger_name, t.passenger_phone, t.rider_note, t.has_pet, t.extra_cargo, t.pet_size, t.pet_note,
         CASE WHEN t.group_id IS NOT NULL THEN (SELECT count(*)::int FROM trips g WHERE g.group_id = t.group_id) END AS group_size,
         (SELECT brand->>'name' FROM market_settings WHERE id = t.market_setting_id) AS brand_name,
         COALESCE(t.payment_method = 'cash', false) AS pay_cash,
         t.business_reference, (SELECT name FROM business_accounts WHERE id = t.business_account_id) AS business_name,
         (SELECT pickup_rules FROM market_settings WHERE id = t.market_setting_id) AS pickup_rules,
         CASE WHEN t.status = 'cancelled' THEN (SELECT c.reason FROM trip_cancellations c WHERE c.trip_id = t.id ORDER BY c.created_at DESC LIMIT 1) END AS cancel_reason,
         CASE WHEN t.status IN ('requested', 'unfulfilled') THEN (SELECT c.cancelled_by = 'driver' AND c.outcome = 'redispatched' FROM trip_cancellations c WHERE c.trip_id = t.id ORDER BY c.created_at DESC LIMIT 1) END AS driver_cancelled,
         (SELECT status FROM payments WHERE trip_id = t.id AND kind = 'fare') AS fare_status,
         EXISTS (SELECT 1 FROM payments WHERE trip_id = t.id AND kind = 'tip') AS has_tip,
         CASE WHEN t.driver_id IS NOT NULL THEN ${driverRatingSql('t.driver_id')} END AS driver_rating,
         ${riderRatingSql('t.customer_id')} AS rider_rating,
         (SELECT fleet_number FROM drivers WHERE id = t.driver_id) AS driver_number,
         t.unfulfilled_reason,
         (SELECT split_part(btrim(u.full_name), ' ', 1) FROM drivers d JOIN users u ON u.id = d.user_id WHERE d.id = t.driver_id) AS driver_first_name,
         (SELECT ${shortNameSql('u.full_name')} FROM drivers d JOIN users u ON u.id = d.user_id WHERE d.id = t.driver_id) AS driver_name,
         (SELECT photo_storage_key FROM drivers WHERE id = t.driver_id) AS driver_photo_key,
         v.make AS vehicle_make, v.model AS vehicle_model, v.colour AS vehicle_colour, v.plate AS vehicle_plate,
         (t.service_type = 'taxi' AND t.status = 'matched' AND EXISTS (
            SELECT 1 FROM trips o WHERE o.driver_id = t.driver_id AND o.id <> t.id AND o.service_type = 'taxi' AND o.status = 'in_progress')) AS queued
    FROM trips t LEFT JOIN parcels p ON p.trip_id = t.id
    -- The car: the one used for the ride once it started, else the driver's current car.
    LEFT JOIN vehicles v ON v.id = COALESCE(t.vehicle_id, (SELECT current_vehicle_id FROM drivers WHERE id = t.driver_id))`;

export function toLiveTrip(r: TripRow, audience: 'driver' | 'rider', driverLocation?: { lat: number; lng: number } | null): LiveTrip {
  const t: LiveTrip = {
    id: r.id, service_type: r.service_type, status: r.status, driver_id: r.driver_id,
    pickup: { lat: r.pickup_lat, lng: r.pickup_lng }, dropoff: { lat: r.dropoff_lat, lng: r.dropoff_lng },
    pickup_address: r.pickup_address, dropoff_address: r.dropoff_address, total_cents: r.total_cents,
  };
  if (r.stops?.length) t.stops = r.stops.map((x) => ({ lat: x.lat, lng: x.lng, address: x.address ?? null }));
  if (r.parcel_size) {
    t.parcel = { size: r.parcel_size, is_express: !!r.is_express, heavy: !!r.is_heavy, proof_required: r.proof_required ?? 'pin' };
    // The sender and the courier read the same description when the parcel changes hands.
    if (r.weight_kg != null) t.parcel.weight_kg = Number(r.weight_kg);
    t.parcel.boxes = r.boxes ?? 1;
    if (r.label_code) t.parcel.label_code = r.label_code;
    if (r.recipient_name) t.parcel.recipient_name = r.recipient_name;
    if (r.sender_confirmed_at) Object.assign(t.parcel, { contents: r.contents, sender_confirmed_at: new Date(r.sender_confirmed_at).toISOString() });
    if (r.picked_up_at) t.parcel.picked_up_at = new Date(r.picked_up_at).toISOString();
    if (r.delivered_at) Object.assign(t.parcel, { pod_method: r.pod_method, delivered_at: new Date(r.delivered_at).toISOString() });
    if (audience === 'driver') {
      Object.assign(t.parcel, {
        instructions: r.instructions,
        pickup_instructions: r.pickup_instructions, dropoff_instructions: r.instructions,
      });
      // Units, entry codes and phone numbers: only the courier who took it (not on the offer), and only
      // the contact of the stop they are heading to (the pickup, then the recipient).
      if (r.driver_id && r.pickup_details) {
        const { contact_name, contact_phone, ...pickup } = r.pickup_details;
        t.parcel.pickup_details = pickup;
        if (r.status === 'matched' || r.status === 'arrived') t.parcel.contact = { name: contact_name, phone: contact_phone };
      }
      if (r.driver_id && r.dropoff_details) t.parcel.dropoff_details = r.dropoff_details;
      if (r.driver_id && r.status === 'picked_up' && r.recipient_phone) t.parcel.contact = { name: r.recipient_name, phone: toE164(r.recipient_phone) };
    }
  }
  if (audience === 'driver') t.payout_cents = r.payout_cents ?? undefined;
  // Each side sees the other's average (one decimal, null = new); never the comments.
  if (audience === 'driver' && r.rider_rating != null) t.rider_rating = publicRating(r.rider_rating);
  if (audience === 'rider' && r.driver_id && r.driver_rating != null) t.driver_rating = publicRating(r.driver_rating);
  if (r.driver_id && r.driver_number != null) t.driver_number = r.driver_number;
  if (r.status === 'cancelled' && r.cancelled_by) t.cancelled_by = r.cancelled_by;
  if (r.status === 'cancelled' && r.cancel_reason && r.cancelled_by === 'driver') t.cancel_reason = r.cancel_reason;
  if (audience === 'rider' && r.driver_cancelled && (r.status === 'requested' || r.status === 'unfulfilled')) t.driver_cancelled = true;
  if (r.passengers) t.passengers = r.passengers;
  if (r.street_hail) t.street_hail = true;
  if (r.rider_note) t.rider_note = r.rider_note;
  if (r.has_pet) {
    t.has_pet = true;
    if (r.pet_size) t.pet_size = r.pet_size;
    if (r.pet_note) t.pet_note = r.pet_note;
  }
  if (r.extra_cargo) t.extra_cargo = true;
  if (r.group_id && r.group_seq) t.group = { id: r.group_id, seq: r.group_seq, size: r.group_size ?? r.group_seq };
  // Ordered for someone else: the rider sees who rides; the driver gets their name and number to call.
  if (r.passenger_name || r.passenger_phone) {
    t.passenger_contact = audience === 'driver'
      // The phone only once the trip is theirs (not on the offer).
      ? { name: r.passenger_name ?? null, phone: r.driver_id ? r.passenger_phone ?? null : null }
      : { name: r.passenger_name ?? null, phone: null };
  }
  // Company account: the driver knows not to take payment.
  if (r.business_name) t.billed_to = { name: r.business_name, ...(audience === 'rider' ? { reference: r.business_reference ?? null } : {}) };
  if (r.pay_cash) t.pay_cash = true;
  if (r.scheduled_for) {
    t.scheduled_for = new Date(r.scheduled_for).toISOString();
    if (r.arrive_by) t.arrive_by = new Date(r.arrive_by).toISOString();
    // Waiting for its dispatch time: not "looking for a driver" yet.
    if (r.status === 'requested' && !r.dispatched_at) t.booked = true;
  }
  const rules = pickupRules(r.pickup_rules as never);
  // Late driver: the rider may take another driver or cancel at no charge.
  if (r.status === 'matched' && r.delay_level) {
    t.delay = { level: r.delay_level as 1 | 2, since: r.transit_started_at ? new Date(r.transit_started_at).toISOString() : null };
  }
  // No-show clock: both sides see when the wait ends.
  if (r.status === 'arrived' && r.arrived_at) {
    t.arrived_at = new Date(r.arrived_at).toISOString();
    t.no_show_at = noShowAllowedAt(new Date(r.arrived_at), rules).toISOString();
  }
  if (r.queued) t.queued = true;
  if (audience === 'rider' && r.new_estimate_cents != null) t.estimate_cents = r.new_estimate_cents;
  if (r.dispatch_charge?.amount_cents) t.dispatch_charge_cents = r.dispatch_charge.amount_cents;
  if (audience === 'rider' && r.driver_id && driverLocation !== undefined) t.driver_location = driverLocation;
  // Who is coming: first name and the car, so the rider spots the right one.
  if (audience === 'rider' && r.driver_id && ['matched', 'arrived', 'in_progress', 'picked_up', 'completed'].includes(r.status)) {
    t.driver = {
      first_name: r.driver_first_name || null, name: r.driver_name || null, photo_url: null,
      vehicle: r.vehicle_plate ? { make: r.vehicle_make ?? '', model: r.vehicle_model ?? '', colour: r.vehicle_colour ?? null, plate: r.vehicle_plate } : null,
    };
  }
  if (r.status === 'unfulfilled' && r.unfulfilled_reason) t.unfulfilled_reason = r.unfulfilled_reason;
  if (audience === 'rider' && r.status === 'completed') {
    // Tips come after the ride, on the card that paid the fare; rides paid outside the app get none.
    t.final_cents = r.charged_cents ?? null;
    t.tip_allowed = r.fare_status === 'captured' && !!r.driver_id && !r.has_tip;
  }
  return t;
}

/** Database side of live dispatch: loads trips and drivers, runs matching rounds, records results. */
export class Dispatcher {
  readonly cfg: DispatchConfig;
  readonly licensing: TaxiLicensingConfig;
  private running = new Set<string>();
  /** Trips being dispatched here, oldest first: told when a driver becomes free. */
  private waiting = new Map<string, FreeSignal>();
  private idle: Promise<unknown>[] = [];

  constructor(private db: pg.Pool, private repo: Repo, private hub: LiveHub, private opts: DispatcherOptions = {}) {
    this.cfg = { ...DEFAULT_CONFIG, ...opts.config };
    this.licensing = opts.licensing ?? taxiLicensingFromEnv(process.env);
    hub.isDispatching = (id) => this.running.has(id);
    hub.onDriverFree = (driverId, by) => {
      for (const [tripId, signal] of this.waiting) if (tripId !== by) signal.free(driverId);
    };
    // An offer withdrawn because the rider cancelled is not the driver's answer: not kept.
    hub.onOfferResult = async (driverId, tripId, result, offeredAt) => {
      await this.db.query(
        `INSERT INTO driver_offers (trip_id, driver_id, result, offered_at)
         SELECT $1, $2, $3, $4 WHERE NOT ($3 = 'declined' AND EXISTS (SELECT 1 FROM trips WHERE id = $1 AND status = 'cancelled'))`,
        [tripId, driverId, result, offeredAt]);
    };
  }

  /** A trip as its rider sees it, with the driver's live position. */
  async riderTrip(r: TripRow, etaSec?: number | null): Promise<LiveTrip> {
    const t = toLiveTrip(r, 'rider', r.driver_id ? await this.hub.location(r.driver_id) : undefined);
    if (t.driver && this.opts.photos) t.driver.photo_url = await this.opts.photos.url(r.driver_photo_key).catch(() => null);
    // Minutes to the pickup from the first message on (not only once the car moves).
    if (r.driver_id && (r.status === 'matched' || r.status === 'arrived')) {
      t.eta_sec = etaSec !== undefined ? etaSec : r.status === 'matched' ? await this.hub.pickupEta(r.driver_id, r.id, { lat: r.pickup_lat, lng: r.pickup_lng }).catch(() => null) : 0;
    }
    // Other customers' stops before this parcel's, so a courier driving elsewhere makes sense.
    if (r.driver_id && r.service_type === 'parcel' && (r.status === 'matched' || r.status === 'picked_up')) {
      const run = await this.hub.runEta(r.driver_id, r.id).catch(() => null);
      if (run?.stops_before) t.stops_before = run.stops_before;
      if (run && r.status === 'picked_up') t.eta_sec = run.eta_sec;
    }
    return t;
  }

  async trip(id: string): Promise<TripRow | null> {
    const { rows } = await this.db.query(`${TRIP_SQL} WHERE t.id = $1`, [id]);
    return rows[0] ?? null;
  }

  async activeTripsFor(role: 'driver' | 'rider', id: string): Promise<TripRow[]> {
    const col = role === 'driver' ? 't.driver_id' : 't.customer_id';
    const statuses = role === 'driver' ? ['matched', 'arrived', 'in_progress', 'picked_up'] : ['requested', 'matched', 'arrived', 'in_progress', 'picked_up'];
    const { rows } = await this.db.query(`${TRIP_SQL} WHERE ${col} = $1 AND t.status = ANY($2) ORDER BY t.requested_at`, [id, statuses]);
    return rows;
  }

  /**
   * Rider rides that ended in the last 3 hours and still wait for the rider (receipt, tip, rating):
   * sent on (re)connect, so a rider whose app was closed at drop-off still sees the end of the ride.
   * Same for trips their driver cancelled in the last hour: the app says so instead of showing nothing.
   */
  async endedTripsForRider(customerId: string): Promise<TripRow[]> {
    const { rows } = await this.db.query(
      `${TRIP_SQL} WHERE t.customer_id = $1 AND t.status = 'completed' AND t.completed_at > now() - interval '3 hours'
         AND NOT EXISTS (SELECT 1 FROM trip_ratings r WHERE r.trip_id = t.id) ORDER BY t.completed_at DESC LIMIT 3`, [customerId]);
    const { rows: dropped } = await this.db.query(
      `${TRIP_SQL} WHERE t.customer_id = $1 AND t.status IN ('cancelled', 'unfulfilled') AND t.cancelled_by IS DISTINCT FROM 'rider' AND t.cancelled_by IS DISTINCT FROM 'staff'
         AND (SELECT c.cancelled_by = 'driver' AND c.created_at > now() - interval '1 hour' FROM trip_cancellations c WHERE c.trip_id = t.id ORDER BY c.created_at DESC LIMIT 1)
       ORDER BY t.requested_at DESC LIMIT 3`, [customerId]);
    return [...rows, ...dropped];
  }

  /**
   * Dispatch profile of a driver: capability flags and mode from `drivers`, and permits from
   * the onboarding forms whose documents are all verified (each form lists the permits it
   * grants, e.g. 'CA-ON-OTTAWA:taxi'). Taxi permits count only once `taxi_approved` is set.
   */
  async loadProfile(driverId: string): Promise<DriverProfileState | null> {
    const d = await this.repo.getDriver(driverId);
    if (!d || d.status !== 'approved') return null;
    const { rows: docs } = await this.db.query(
      `SELECT p.permit_type, p.verified_status, to_char(p.expires_at, 'YYYY-MM-DD') AS expires_at,
              j.code, ST_Y(ST_PointOnSurface(j.boundary::geometry)) AS lat, ST_X(ST_PointOnSurface(j.boundary::geometry)) AS lng
         FROM driver_permits p JOIN jurisdictions j ON j.id = p.jurisdiction_id
        WHERE p.driver_id = $1 AND p.verified_status = 'verified'`, [driverId]);
    const permits = new Set<string>();
    const seen = new Set<string>();
    for (const doc of docs) {
      if (seen.has(doc.code)) continue;
      seen.add(doc.code);
      const chain = await this.repo.jurisdictionChain(doc.lat, doc.lng);
      const codes = chain.map((c) => c.code);
      const schema = (await this.repo.publishedOnboardingSchema(chain, d.driver_class)) ?? bundledSchema(codes, d.driver_class);
      if (!schema || seen.has(`schema:${schema.jurisdiction_code}`)) continue;
      seen.add(`schema:${schema.jurisdiction_code}`);
      const covered = docs.filter((x) => x.code === schema.jurisdiction_code || x.code.startsWith(`${schema.jurisdiction_code}-`));
      if (!allPermitsVerified(schema, covered)) continue;
      for (const g of schema.grants_permits ?? []) {
        if (g.endsWith(':taxi') && !d.taxi_approved) continue;
        permits.add(g);
      }
    }
    // Test driver approved by a super admin without documents (migration 0027): the markets' permits for their class.
    if (d.test_driver) {
      for (const chain of TEST_DRIVER_MARKETS) {
        for (const g of bundledSchema(chain, d.driver_class)?.grants_permits ?? []) {
          if (g.endsWith(':taxi') && !d.taxi_approved) continue;
          permits.add(g);
        }
      }
    }
    // Pro Taxi daily vehicle inspection (migration 0021): no taxi offers without a valid one where it is required.
    const inspected = d.taxi_approved
      ? !!(await this.db.query(`SELECT driver_inspection_ok($1) AS ok`, [driverId])).rows[0]?.ok
      : false;
    return {
      driver_id: d.id,
      can_drive_taxi: !!d.taxi_approved && inspected,
      can_deliver_parcel: !!d.can_deliver_parcel,
      active_mode: d.active_mode,
      permits: [...permits],
      capacity_units: VEHICLE_CAPACITY[d.vehicle_type] ?? 6,
      passenger_seats: d.passenger_seats ?? null,
      acceptance_rate: await this.acceptanceRate(driverId),
    };
  }

  /**
   * The driver's own "can I get rides?" check for the home screen: each condition matching needs,
   * so a driver who is online but never offered a ride sees what is missing.
   */
  async readiness(driverId: string) {
    const d = await this.repo.getDriver(driverId);
    const p = await this.refreshDriver(driverId);
    const seen = await this.hub.store.seenAt(driverId);
    const now = Date.now();
    const wantsTaxi = d?.active_mode === 'taxi' || d?.active_mode === 'both';
    const checks = {
      approved: d?.status === 'approved',
      online: !!d && d.active_mode !== 'offline',
      taxi_approved: !wantsTaxi || !!d?.taxi_approved,
      inspection: !wantsTaxi || !d?.taxi_approved || !!p?.can_drive_taxi,
      permits: !wantsTaxi || !!p?.permits.some((x) => x.endsWith(':taxi')),
      connected: await this.hub.isConnected(driverId),
      gps: seen != null && now - seen <= this.hub.store.staleAfter,
    };
    return { ready: Object.values(checks).every(Boolean), checks, seen_sec_ago: seen != null ? Math.round((now - seen) / 1000) : null };
  }

  /** Share of offers accepted over 30 days; 0.9 until the driver has answered 5 offers. */
  async acceptanceRate(driverId: string): Promise<number> {
    const r = (await this.db.query(
      `SELECT count(*)::int AS n, count(*) FILTER (WHERE result = 'accepted')::int AS yes
         FROM driver_offers WHERE driver_id = $1 AND offered_at > now() - interval '30 days'`, [driverId])).rows[0];
    return r.n >= 5 ? r.yes / r.n : 0.9;
  }

  /** Re-read a driver after a mode change or a permit decision. */
  async refreshDriver(driverId: string) {
    const gen = this.bumpGen(driverId);
    const p = await this.loadProfile(driverId);
    // A newer mode switch landed while this one was reading: it has the fresher state.
    if (p && gen === this.profileGen.get(driverId)) await this.hub.setProfile(p);
    return p;
  }

  private profileGen = new Map<string, number>();
  private bumpGen(driverId: string) {
    const n = (this.profileGen.get(driverId) ?? 0) + 1;
    this.profileGen.set(driverId, n);
    return n;
  }

  /**
   * Mode switch (offline / parcel / taxi / both): when the driver's profile is already cached, only its
   * mode changes now and the full re-read runs in the background. Otherwise it is read before answering.
   */
  async switchMode(driverId: string, mode: DriverProfileState['active_mode']) {
    const cached = await this.hub.profile(driverId);
    if (!cached) { await this.refreshDriver(driverId); return; }
    const gen = this.bumpGen(driverId);
    await this.hub.setProfile({ ...cached, active_mode: mode });
    const full = this.loadProfile(driverId)
      .then(async (p) => { if (p && gen === this.profileGen.get(driverId)) await this.hub.setProfile(p); })
      .catch((e) => console.error('driver profile refresh failed', driverId, e));
    this.idle.push(full);
  }

  /**
   * Start dispatch in the background. Safe to call twice for one trip, on any instance: a shared
   * key makes sure only one instance runs it.
   */
  start(tripId: string, exclude: string[] = []) {
    if (this.running.has(tripId)) return;
    this.running.add(tripId);
    const key = `${this.hub.prefix}dispatching:${tripId}`;
    const run = (async () => {
      if (!(await this.hub.kv.set(key, this.hub.instanceId, { nx: true, px: DISPATCH_LEASE_MS }))) return null;
      try { return await this.run(tripId, exclude); } finally {
        this.running.delete(tripId);
        this.waiting.delete(tripId);
        this.hub.broker.forget(tripId);
        await this.hub.offerDone(tripId).catch(() => undefined);
        await this.hub.kv.delIfEquals(key, this.hub.instanceId);
      }
    })()
      .catch((e) => console.error('dispatch failed', tripId, e))
      .finally(() => { this.running.delete(tripId); });
    this.idle.push(run);
  }

  /** Tests: wait until every started dispatch has finished. */
  async settle() { while (this.idle.length) await this.idle.shift(); }

  /** Whether a dispatch for this trip is running on any instance. */
  async isRunning(tripId: string) {
    return this.running.has(tripId) || !!(await this.hub.kv.get(`${this.hub.prefix}dispatching:${tripId}`));
  }

  /**
   * Why a driver can't take this trip when staff assign it by hand (null = they can): same rules as
   * automatic dispatch (approved, working mode, not disabled, free, and for taxis the pickup-side licence).
   */
  async qualifies(row: TripRow, driverId: string): Promise<'driver_not_available' | 'driver_busy' | 'driver_no_permit' | 'driver_too_few_seats' | null> {
    const p = await this.loadProfile(driverId);
    if (!p) return 'driver_not_available';
    if (row.service_type === 'taxi' && !fitsParty(p.passenger_seats, seatsNeeded(row.passengers))) return 'driver_too_few_seats';
    const disabled = (await this.db.query(`SELECT u.disabled_at FROM drivers d JOIN users u ON u.id = d.user_id WHERE d.id = $1`, [driverId])).rows[0]?.disabled_at;
    if (disabled) return 'driver_not_available';
    const taxi = row.service_type === 'taxi';
    const mode = taxi ? ['taxi', 'both'] : ['parcel', 'both'];
    if (!(taxi ? p.can_drive_taxi : p.can_deliver_parcel) || !mode.includes(p.active_mode)) return 'driver_not_available';
    const others = (await this.activeTripsFor('driver', driverId)).filter((t) => t.id !== row.id);
    if (taxi ? others.length > 0 : others.some((t) => t.service_type === 'taxi')) return 'driver_busy';
    if (taxi) {
      const [pc, dc] = await Promise.all([this.repo.jurisdictionChain(row.pickup_lat, row.pickup_lng), this.repo.jurisdictionChain(row.dropoff_lat, row.dropoff_lng)]);
      const rules = taxiPermitRules(pc.map((c) => c.code), dc.map((c) => c.code), this.licensing);
      const has = (set: string[]) => set.every((x) => p.permits.includes(x));
      if (!rules || !(has(rules.required) || rules.alternatives.some(has))) return 'driver_no_permit';
    }
    return null;
  }

  /**
   * May this driver start a street hail here? Taxi approved with a valid inspection, not disabled,
   * no other trip under way or on the way, and licensed to pick up at this spot.
   */
  async streetHailCheck(driverId: string, at: { lat: number; lng: number }): Promise<'driver_not_available' | 'driver_busy' | 'driver_no_permit' | null> {
    const p = await this.loadProfile(driverId);
    if (!p?.can_drive_taxi) return 'driver_not_available';
    const disabled = (await this.db.query(`SELECT u.disabled_at FROM drivers d JOIN users u ON u.id = d.user_id WHERE d.id = $1`, [driverId])).rows[0]?.disabled_at;
    if (disabled) return 'driver_not_available';
    if ((await this.activeTripsFor('driver', driverId)).length) return 'driver_busy';
    const codes = (await this.repo.jurisdictionChain(at.lat, at.lng)).map((c) => c.code);
    const rules = taxiPermitRules(codes, codes, this.licensing);
    const has = (set: string[]) => set.every((x) => p.permits.includes(x));
    if (!rules || !(has(rules.required) || rules.alternatives.some(has))) return 'driver_no_permit';
    return null;
  }

  private async run(tripId: string, exclude: string[] = []): Promise<DispatchOutcome | null> {
    const row = await this.trip(tripId);
    if (!row || row.status !== 'requested') return null;
    const pickup = { lat: row.pickup_lat, lng: row.pickup_lng };

    let required: string[] = [];
    let alternatives: string[][] = [];
    if (row.service_type === 'taxi') {
      const [pc, dc] = await Promise.all([this.repo.jurisdictionChain(pickup.lat, pickup.lng), this.repo.jurisdictionChain(row.dropoff_lat, row.dropoff_lng)]);
      // Taxis pick up on their own side of a border; booked return pickups across it only
      // where TAXI_RETURN_PICKUP allows them (see packages/dispatch/src/border.ts).
      const rules = taxiPermitRules(pc.map((c) => c.code), dc.map((c) => c.code), this.licensing);
      if (!rules) return this.finishUnfulfilled(row, { reason: 'area_closed', drivers: [], at: new Date().toISOString() });
      required = rules.required;
      alternatives = rules.alternatives;
    }
    // Parcels: couriers cross the border freely, so no permit filter beyond can_deliver_parcel.

    await this.hub.setOfferTrip(toLiveTrip(row, 'driver'));
    const tried = new Set<string>(exclude);
    // Several taxis in one order: never two of them to the same driver (e.g. chained behind taxi 1).
    if (row.group_id) {
      const { rows: sib } = await this.db.query(`SELECT driver_id FROM trips WHERE group_id = $1 AND id <> $2 AND driver_id IS NOT NULL`, [row.group_id, row.id]);
      for (const x of sib) tried.add(x.driver_id);
    }
    // Drivers who asked for customers rated higher than this one (Preferences) don't get the offer.
    const filtered = await this.ratingFiltered(row);
    // Neither do drivers who turned off pets, extra cargo or cash, when the ride has one.
    const optedOut = await this.optionFiltered(row);
    const skip = { has: (id: string) => tried.has(id) || filtered.has(id) || optedOut.has(id) };
    // Drivers this trip could go to who are answering another trip's offer right now.
    let held = false;
    const store = scopedStore(this.hub.store, skip, { held: () => { held = true; }, freed: (id) => this.hub.driverFree(id, tripId) });
    const signal = new FreeSignal(skip);
    this.waiting.set(tripId, signal);
    const deps = { store, eta: this.hub.eta, channel: this.hub.channel };
    const cfg = await this.configFor(tripId);
    const rounds = this.opts.rounds ?? 3;

    let diagnosis: DispatchDiagnosis | undefined;
    let round = 0;
    let roundEnds: number | undefined;
    let holdUntil = 0;
    for (;;) {
      held = false;
      signal.reset();
      let outcome = row.service_type === 'taxi'
        ? await dispatchTaxi({ trip_id: tripId, service_type: 'taxi', pickup, required_permits: required, alternative_permits: alternatives, min_seats: seatsNeeded(row.passengers) }, deps, cfg)
        : await dispatchParcel({
          trip_id: tripId, service_type: 'parcel', pickup, required_permits: [], parcel_id: tripId,
          dropoff: { lat: row.dropoff_lat, lng: row.dropoff_lng }, size_units: parcelLoad(row).parcel_units!, is_express: !!row.is_express,
        }, deps, cfg);

      // Nobody free within the market's search radius (night, far pickup): the whole fleet at once, first to accept.
      if (outcome.status === 'no_drivers_nearby' && cfg.fleet_broadcast) {
        const req: DispatchRequest = row.service_type === 'taxi'
          ? { trip_id: tripId, service_type: 'taxi', pickup, required_permits: required, alternative_permits: alternatives, min_seats: seatsNeeded(row.passengers) }
          : { trip_id: tripId, service_type: 'parcel', pickup, required_permits: [] };
        const load = parcelLoad(row);
        const fleet = (await this.fleetDrivers(skip)).filter((d) => load.parcel_units == null || canCarry(d, load.parcel_units, !!load.is_express));
        if (fleet.length) outcome = await offerFleetWide(req, fleet, deps, cfg);
      }
      if (outcome.status === 'matched') {
        await this.hub.store.unlock(outcome.driver_id, tripId);
        const { rows } = await this.db.query(
          `UPDATE trips SET driver_id = $2, status = 'matched', ${matchedSql(!!outcome.chained)} WHERE id = $1 AND status = 'requested' RETURNING id`, [tripId, outcome.driver_id]);
        if (!rows.length) {
          // Rider cancelled while the driver was accepting: free the driver.
          await this.hub.store.setActiveTrip(outcome.driver_id, (await this.hub.activeTrips(outcome.driver_id)).length ? 'parcel' : 'none');
          await this.hub.toDriver(outcome.driver_id, { type: 'offer_withdrawn', trip_id: tripId, reason: 'trip_cancelled' });
          await this.hub.driverFree(outcome.driver_id, tripId);
          return null;
        }
        // Where the driver sets off from: their position, or the drop-off they finish first (chained ride).
        const st = await this.hub.store.get(outcome.driver_id);
        const from = st ? (chainDropoff(st) && outcome.chained ? chainDropoff(st)! : { lat: st.lat, lng: st.lng }) : null;
        await this.applyDispatchCharge(row, from);
        const matched = (await this.trip(tripId))!;
        await this.hub.attachTrip(outcome.driver_id, {
          id: tripId, customer_id: row.customer_id, service_type: row.service_type, status: 'matched', pickup,
          dropoff: { lat: row.dropoff_lat, lng: row.dropoff_lng }, ...parcelLoad(row),
        });
        await this.publish(matched);
        return outcome;
      }
      if (outcome.status === 'unfulfilled_retry') outcome.offered.forEach((id) => tried.add(id));
      // Nobody matched this round: look at every online driver (this also refreshes a driver whose
      // cached profile is out of date, e.g. inspection signed since they connected).
      diagnosis = await this.diagnose(row, tried, filtered, optedOut).catch((e) => { console.error('dispatch diagnosis failed', tripId, e); return undefined; });

      // Wait for the next round, or until another trip lets go of a driver, whichever comes first.
      // An attempt made because a driver came free is extra: it doesn't use up a round.
      if (round < rounds - 1) {
        roundEnds ??= Date.now() + (this.opts.retryDelayMs ?? 15_000);
        if (!(await signal.wait(roundEnds - Date.now()))) { round++; roundEnds = undefined; }
      } else {
        // Out of rounds. A driver still answering another offer (up to 40 s) may be free in a moment: don't give up on them yet.
        holdUntil ||= Date.now() + HOLD_MAX_MS;
        if (!(held || signal.fired) || Date.now() >= holdUntil) break;
        await signal.wait(HOLD_RECHECK_MS);
      }
      const now = await this.trip(tripId);
      if (!now || now.status !== 'requested') return null;
    }
    return this.finishUnfulfilled(row, diagnosis);
  }

  /**
   * Why no online driver took this trip. Each driver in a working mode is checked against the same
   * rules as matching (approval, taxi approval and daily inspection, mode, permits, seats, fresh GPS,
   * free, within reach); drivers offered the trip who let it go count as "no answer".
   */
  async diagnose(row: TripRow, offered: Set<string>, ratingFiltered: Set<string> = new Set(),
    optedOut: Map<string, OptedOut> = new Map()): Promise<DispatchDiagnosis> {
    const taxi = row.service_type === 'taxi';
    const pickup = { lat: row.pickup_lat, lng: row.pickup_lng };
    const { rows: online } = await this.db.query(
      `SELECT d.id, d.fleet_number, u.full_name, d.active_mode, d.taxi_approved FROM drivers d JOIN users u ON u.id = d.user_id
        WHERE d.active_mode <> 'offline' AND u.disabled_at IS NULL ORDER BY d.id LIMIT 200`);
    let rules: { required: string[]; alternatives: string[][] } | null = { required: [], alternatives: [] };
    if (taxi) {
      const [pc, dc] = await Promise.all([this.repo.jurisdictionChain(pickup.lat, pickup.lng), this.repo.jurisdictionChain(row.dropoff_lat, row.dropoff_lng)]);
      rules = taxiPermitRules(pc.map((c) => c.code), dc.map((c) => c.code), this.licensing);
    }
    const reach = (await this.configFor(row.id)).max_ring_k * 800 + 400;
    const now = Date.now();
    const drivers: DriverDiagnosis[] = [];
    for (const d of online) {
      const base = { driver_id: d.id as string, driver_number: (d.fleet_number as number | null) ?? null, name: (d.full_name as string | null) ?? null };
      const p = await this.loadProfile(d.id);
      if (p) {
        const cached = await this.hub.profile(d.id);
        if (!cached || JSON.stringify({ ...cached, acceptance_rate: 0 }) !== JSON.stringify({ ...p, acceptance_rate: 0 })) await this.hub.setProfile(p);
      }
      const seen = await this.hub.store.seenAt(d.id);
      const st = await this.hub.store.get(d.id);
      const dist = st ? Math.round(haversineM(st, pickup)) : undefined;
      const seenAgo = seen != null ? Math.round((now - seen) / 1000) : undefined;
      const extra = { ...(dist != null ? { distance_m: dist } : {}), ...(seenAgo != null ? { seen_sec_ago: seenAgo } : {}) };
      const issue = ((): DriverDiagnosis['issue'] => {
        if (offered.has(d.id)) return 'offered_no_answer';
        if (!p) return 'not_approved';
        if (taxi && !p.can_drive_taxi) return d.taxi_approved ? 'inspection_missing' : 'taxi_not_approved';
        if (!taxi && !p.can_deliver_parcel) return 'parcel_not_allowed';
        if (!(taxi ? ['taxi', 'both'] : ['parcel', 'both']).includes(p.active_mode)) return 'wrong_mode';
        if (taxi && rules) {
          const has = (set: string[]) => set.every((x) => p.permits.includes(x));
          if (!(has(rules.required) || rules.alternatives.some(has))) return 'no_permit';
        }
        if (taxi && !fitsParty(p.passenger_seats, seatsNeeded(row.passengers))) return 'too_few_seats';
        if (ratingFiltered.has(d.id)) return 'rider_rating';
        const option = optedOut.get(d.id);
        if (option) return option;
        if (seen == null || !st) return 'no_gps';
        if (now - seen > this.hub.store.staleAfter) return 'gps_stale';
        if (taxi ? st.active_trip_type !== 'none' : st.active_trip_type === 'taxi') return 'busy';
        if (dist != null && dist > reach) return 'too_far';
        return 'eligible';
      })();
      drivers.push({ ...base, issue, ...extra });
    }
    const reason: UnfulfilledReason = !rules ? 'area_closed'
      : !drivers.length ? 'no_drivers_online'
        : drivers.some((x) => x.issue === 'offered_no_answer') ? 'no_answer'
          : drivers.every((x) => x.issue === 'busy') ? 'drivers_busy'
            : 'no_drivers_nearby';
    return { reason, drivers, at: new Date(now).toISOString() };
  }

  /**
   * Online drivers whose minimum customer rating (Preferences) is above this customer's average. A customer
   * without a shown average yet ("new") is offered to everyone. Staff assigning by hand are not limited by it.
   */
  async ratingFiltered(row: TripRow): Promise<Set<string>> {
    const avg = publicRating(row.rider_rating).average;
    if (avg == null) return new Set();
    const { rows } = await this.db.query(
      `SELECT id FROM drivers WHERE min_rider_rating IS NOT NULL AND min_rider_rating > $1 AND active_mode <> 'offline'`, [avg]);
    return new Set(rows.map((r) => r.id as string));
  }

  /**
   * Taxi rides with a pet, extra cargo or paid in cash: drivers who turned that off in Preferences (or
   * take only smaller pets), and which one. A pet whose size wasn't given goes to every driver who takes pets.
   * Offline drivers count too, since one may come online between rounds. Staff assigning by hand are not limited.
   */
  async optionFiltered(row: Pick<TripRow, 'service_type' | 'has_pet' | 'extra_cargo' | 'pet_size' | 'pay_cash'>): Promise<Map<string, OptedOut>> {
    if (row.service_type !== 'taxi' || !(row.has_pet || row.extra_cargo || row.pay_cash)) return new Map();
    const { rows } = await this.db.query(
      `SELECT id, issue FROM (
         SELECT id, CASE WHEN $1 AND NOT accept_pets THEN 'no_pets'
                         WHEN $1 AND array_position(ARRAY['small', 'medium', 'large'], $3::text) > array_position(ARRAY['small', 'medium', 'large'], max_pet_size) THEN 'pet_too_large'
                         WHEN $2 AND NOT accept_extra_cargo THEN 'no_extra_cargo'
                         WHEN $4 AND NOT accept_cash THEN 'no_cash' END AS issue
           FROM drivers) d WHERE issue IS NOT NULL`,
      [!!row.has_pet, !!row.extra_cargo, row.pet_size ?? null, !!row.pay_cash]);
    return new Map(rows.map((r) => [r.id as string, r.issue as OptedOut]));
  }

  /** Every online driver with a fresh GPS fix who has not had this trip yet (fleet-wide offer). */
  async fleetDrivers(skip: { has(id: string): boolean }): Promise<DriverState[]> {
    const { rows } = await this.db.query(
      `SELECT d.id FROM drivers d JOIN users u ON u.id = d.user_id WHERE d.active_mode <> 'offline' AND d.status = 'approved' AND u.disabled_at IS NULL LIMIT 500`);
    const ids = rows.map((r) => r.id as string).filter((id) => !skip.has(id));
    const now = Date.now();
    const out: DriverState[] = [];
    for (const id of ids) {
      const seen = await this.hub.store.seenAt(id);
      if (seen == null || now - seen > this.hub.store.staleAfter) continue;
      const st = await this.hub.store.get(id);
      if (st) out.push(st);
    }
    return out;
  }

  /**
   * Out-of-city dispatch charge (market_settings.dispatch.out_of_city_cents, empty = none). Taxis only.
   * Applies when the driver sets off from another city than the pickup's, and the drop-off is not back
   * in the driver's city (it is in the pickup's city or a third one). A city is the municipality the
   * point falls in (e.g. CA-QC-GATINEAU); a point outside every municipality on file counts as its own
   * "no city" area. Set (or cleared) at every match, so a re-dispatch recomputes it for the new driver.
   * Returns the charge applied, if any.
   */
  async applyDispatchCharge(row: TripRow, from: { lat: number; lng: number } | null): Promise<DispatchCharge | null> {
    let charge: DispatchCharge | null = null;
    if (row.service_type === 'taxi' && from) {
      const m = (await this.db.query(
        `SELECT m.dispatch FROM trips t JOIN market_settings m ON m.id = t.market_setting_id WHERE t.id = $1`, [row.id])).rows[0]?.dispatch;
      const cents = Number.isInteger(m?.out_of_city_cents) && m.out_of_city_cents > 0 ? m.out_of_city_cents as number : null;
      if (cents) {
        const [origin, pickup, dropoff] = await Promise.all([
          this.cityAt(from), this.cityAt({ lat: row.pickup_lat, lng: row.pickup_lng }), this.cityAt({ lat: row.dropoff_lat, lng: row.dropoff_lng })]);
        if (outOfCity(origin, pickup, dropoff)) {
          charge = { code: OUT_OF_CITY_CODE, label: 'Out-of-city dispatch charge', amount_cents: cents, origin_city: origin, pickup_city: pickup, dropoff_city: dropoff };
        }
      }
    }
    await this.db.query(`UPDATE trips SET dispatch_charge = $2 WHERE id = $1`, [row.id, charge]);
    return charge;
  }

  /** The municipality a point is in (deepest 'municipality' level of its chain), or null outside all of them. */
  private async cityAt(p: { lat: number; lng: number }): Promise<string | null> {
    const chain = await this.repo.jurisdictionChain(p.lat, p.lng);
    return chain.find((c) => c.level === 'municipality')?.code ?? null;
  }

  /**
   * Matching settings for a trip: the defaults (or test options), with the offer time and trip
   * chaining that staff set per market in Paramètres (market_settings.dispatch, migration 0023).
   */
  async configFor(tripId: string): Promise<DispatchConfig> {
    const d = (await this.db.query(
      `SELECT m.dispatch FROM trips t JOIN market_settings m ON m.id = t.market_setting_id WHERE t.id = $1`, [tripId])).rows[0]?.dispatch;
    if (!d) return this.cfg;
    const cfg = { ...this.cfg };
    const fixed = this.opts.config ?? {}; // set in code (tests): wins over the market
    // Search radius around the pickup (metres), tuned by staff (smaller at rush hour).
    if (fixed.max_ring_k == null && Number.isInteger(d.search_radius_m) && d.search_radius_m >= SEARCH_RADIUS_MIN && d.search_radius_m <= SEARCH_RADIUS_MAX) cfg.max_ring_k = ringsFor(d.search_radius_m);
    if (fixed.fleet_broadcast == null && typeof d.fleet_broadcast === 'boolean') cfg.fleet_broadcast = d.fleet_broadcast;
    if (fixed.offer_timeout_sec == null && Number.isInteger(d.offer_timeout_sec) && d.offer_timeout_sec >= OFFER_TIMEOUT_MIN && d.offer_timeout_sec <= OFFER_TIMEOUT_MAX) cfg.offer_timeout_sec = d.offer_timeout_sec;
    if (fixed.chain_enabled == null && typeof d.chain_enabled === 'boolean') cfg.chain_enabled = d.chain_enabled;
    // null in the market = no distance limit.
    if (!('chain_radius_m' in fixed) && (d.chain_radius_m === null || (Number.isInteger(d.chain_radius_m) && d.chain_radius_m >= CHAIN_RADIUS_MIN && d.chain_radius_m <= CHAIN_RADIUS_MAX))) cfg.chain_radius_m = d.chain_radius_m;
    return cfg;
  }

  private async finishUnfulfilled(row: TripRow, diagnosis?: DispatchDiagnosis) {
    const reason = diagnosis?.reason ?? 'no_drivers_nearby';
    const { rows } = await this.db.query(
      `UPDATE trips SET status = 'unfulfilled', unfulfilled_reason = $2, dispatch_diagnosis = $3 WHERE id = $1 AND status = 'requested' RETURNING id`,
      [row.id, reason, diagnosis ?? null]);
    if (rows.length) {
      if (diagnosis?.drivers.length) console.warn('no driver for trip', row.id, JSON.stringify(diagnosis.drivers.map((d) => `${d.driver_number ?? d.driver_id}:${d.issue}`)));
      await this.publish({ ...row, status: 'unfulfilled', unfulfilled_reason: reason });
      this.opts.onUnfulfilled?.(row.id);
    }
    return { status: 'no_drivers_nearby' } as const;
  }

  /** Push the current trip to its rider and driver. */
  async publish(row: TripRow) {
    // Push for the moments that matter when the app is closed (matched, arrived, delivered...).
    // Queued before the socket messages, so it is on its way by the time the apps hear about it.
    const etaSec = row.status === 'matched' && row.driver_id ? await this.hub.pickupEta(row.driver_id, row.id, { lat: row.pickup_lat, lng: row.pickup_lng }) : null;
    if (row.customer_id) this.hub.notifier?.tripStatus(row, { etaSec });
    // Ordered for someone else: the passenger gets the driver, the car and "your taxi is here" by text.
    if (row.passenger_phone && this.hub.texts) {
      const text = passengerStatusText(row, etaSec != null ? Math.max(1, Math.round(etaSec / 60)) : null);
      if (text) this.hub.texts.send({ to: row.passenger_phone, body: text }).catch((e) => console.warn('passenger text failed', row.id, e));
    }
    await this.refresh(row, etaSec);
  }

  /** Sends the trip to both apps as it is now, with no notification (nothing the closed app must know). */
  async refresh(row: TripRow, etaSec?: number | null) {
    if (row.customer_id) await this.hub.toRider(row.customer_id, { type: 'trip', trip: await this.riderTrip(row, etaSec) });
    if (row.driver_id) await this.hub.toDriver(row.driver_id, { type: 'trip', trip: toLiveTrip(row, 'driver') });
  }
}

/** Same store, but drivers who already passed on this trip are treated as busy in later rounds. */
function scopedStore(store: DriverStateStore, skip: { has(id: string): boolean }, on: { held(): void; freed(driverId: string): Promise<void> }): DriverStateStore {
  return {
    driversInCells: (c) => store.driversInCells(c),
    getStates: (ids) => store.getStates(ids),
    isLocked: async (id) => {
      if (skip.has(id)) return true;
      const locked = await store.isLocked(id);
      if (locked) on.held();
      return locked;
    },
    tryLock: async (id, trip, ttl) => {
      const got = await store.tryLock(id, trip, ttl);
      if (!got) on.held();
      return got;
    },
    unlock: async (id, trip) => { await store.unlock(id, trip); await on.freed(id); },
    setActiveTrip: (id, type) => store.setActiveTrip(id, type),
  };
}

/** Tells one waiting trip that a driver it may still go to is free. Remembers it when that happens mid-attempt. */
class FreeSignal {
  fired = false;
  private wake?: () => void;
  constructor(private skip: { has(id: string): boolean }) {}

  free(driverId: string) {
    if (this.skip.has(driverId)) return;
    this.fired = true;
    this.wake?.();
  }

  reset() { this.fired = false; }

  /** True as soon as a driver is free, false after `ms`. */
  async wait(ms: number): Promise<boolean> {
    if (this.fired) return true;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, Math.max(0, ms));
      this.wake = () => { clearTimeout(timer); resolve(); };
    });
    this.wake = undefined;
    return this.fired;
  }
}
