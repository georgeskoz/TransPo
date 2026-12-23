export interface LatLng { lat: number; lng: number }

export type ActiveMode = 'offline' | 'taxi' | 'parcel' | 'both';

export interface Stop extends LatLng {
  kind: 'pickup' | 'dropoff';
  parcel_id: string;
  /** Express parcel: its stops come before the others. */
  express?: boolean;
}

/** Live driver state, kept in Redis (hash `driver:state:{id}`, TTL ~30 s). */
export interface DriverState extends LatLng {
  driver_id: string;
  can_drive_taxi: boolean;
  can_deliver_parcel: boolean;
  active_mode: ActiveMode;
  /**
   * Operating authorisations as `${jurisdictionCode}:${service}`, e.g. 'CA-QC:taxi',
   * 'CA-ON-OTTAWA:taxi', 'CA-ON:parcel'. Exact-match set, never substring matching.
   */
  permits: string[];
  active_trip_type: 'none' | 'taxi' | 'parcel';
  /** Capacity used by parcels on board or assigned (small=1, medium=2, large=4). */
  load_units: number;
  capacity_units: number;
  /** Passenger seats of the driver's vehicle (vans / 6+ seat vehicles declare theirs). Absent = standard car (4). */
  passenger_seats?: number | null;
  /** Remaining stops in order (parcel route). */
  waypoints: Stop[];
  acceptance_rate: number; // 0..1
}

export interface DispatchRequest {
  trip_id: string;
  service_type: 'taxi' | 'parcel';
  pickup: LatLng;
  /** Every one of these must be in DriverState.permits (resolved from the pickup jurisdiction). */
  required_permits: string[];
  /**
   * Other permit sets that also qualify, ranked after drivers holding `required_permits`
   * (e.g. a Gatineau taxi taking a fare from Ottawa back to Quebec, where a jurisdiction
   * allows that). Built by `taxiPermitRules` in border.ts; empty by default.
   */
  alternative_permits?: string[][];
  /** Taxi party of 5 or more: only vehicles with at least this many passenger seats (see pickup-rules.ts). */
  min_seats?: number | null;
}

export interface ParcelRequest extends DispatchRequest {
  service_type: 'parcel';
  parcel_id: string;
  dropoff: LatLng;
  size_units: number;
  is_express: boolean;
}

/** Road-network travel times in seconds; Infinity when no route exists. */
export interface EtaProvider {
  matrix(origins: LatLng[], destinations: LatLng[]): Promise<number[][]>;
}

export interface DriverStateStore {
  driversInCells(cells: string[]): Promise<string[]>;
  getStates(driverIds: string[]): Promise<DriverState[]>;
  isLocked(driverId: string): Promise<boolean>;
  /** SET dispatch:lock:{id} tripId NX EX ttl */
  tryLock(driverId: string, tripId: string, ttlSec: number): Promise<boolean>;
  /** Delete the lock only if it is still held by this trip (compare-and-delete in Lua). */
  unlock(driverId: string, tripId: string): Promise<void>;
  setActiveTrip(driverId: string, type: 'none' | 'taxi' | 'parcel'): Promise<void>;
  /**
   * Trip chaining: drivers carrying a taxi passenger whose drop-off is in one of these cells
   * (same H3 resolution as positions). Optional: stores without it only chain drivers found
   * by the position scan.
   */
  driversEndingInCells?(cells: string[]): Promise<string[]>;
  /** Trip chaining without a distance limit: every driver with one taxi passenger aboard and nothing queued. */
  chainableDrivers?(): Promise<string[]>;
}

/** 'withdrawn': another driver took the ride first (fleet-wide offer): not the driver's answer, not recorded. */
export type OfferResult = 'accepted' | 'declined' | 'timeout' | 'withdrawn';

export interface OfferPayload {
  trip_id: string; eta_sec: number; batched?: boolean;
  /** Trip chaining: the driver takes this one after dropping off the passenger aboard. */
  chained?: boolean;
}

export interface OfferChannel {
  offer(driverId: string, payload: OfferPayload, timeoutSec: number, opts?: { concurrent?: boolean }): Promise<OfferResult>;
  /** Fleet-wide offer: another driver took the ride, take it back from everyone else. */
  withdrawOthers?(tripId: string, keepDriverId: string): void | Promise<void>;
  /** Fleet-wide offer: this driver accepted a moment after the winner; tell them it is taken. */
  taken?(driverId: string, tripId: string): void | Promise<void>;
}

export interface DispatchConfig {
  h3_resolution: number;
  max_ring_k: number;
  top_n_for_matrix: number;
  offer_timeout_sec: number;
  /** Seconds of ETA a perfect acceptance rate is worth (tie-breaker). */
  acceptance_weight_sec: number;
  max_offers: number;
  max_batch_detour_sec: number;
  /** Max delay any already-assigned stop may suffer from a batch insert. */
  max_existing_stop_delay_sec: number;
  batch_bonus_sec: number;
  /** Penalty for drivers who only qualify through `alternative_permits`, so local drivers go first. */
  alternative_permit_penalty_sec: number;
  /**
   * Trip chaining (taxis): a driver whose passenger is aboard may be offered the next ride. Their ETA
   * = to the drop-off + `chain_dropoff_sec` (passenger out, payment) + drop-off to the new pickup,
   * ranked against free drivers, so the offer goes to whoever reaches the pickup soonest. No distance
   * limit by default (Mr. Kozah 2026-12-14: the driver decides); a market may still set
   * `chain_radius_m` (drop-off to pickup) or code may set `chain_max_remaining_sec`. null = no limit.
   */
  chain_enabled: boolean;
  chain_radius_m: number | null;
  chain_max_remaining_sec: number | null;
  chain_dropoff_sec: number;
  /**
   * When nobody is free within the search radius (max_ring_k), offer the ride to every eligible
   * online driver at once, whatever the distance (night, far pickups); the first to accept gets it.
   */
  fleet_broadcast: boolean;
  /** Most drivers one fleet-wide offer goes to. */
  fleet_broadcast_max: number;
}

/** Limits staff can set per market in Paramètres (API check and portal form). */
export const OFFER_TIMEOUT_MIN = 10, OFFER_TIMEOUT_MAX = 60;
export const CHAIN_RADIUS_MIN = 200, CHAIN_RADIUS_MAX = 50_000;
/** Search radius staff can set per market (metres). */
export const SEARCH_RADIUS_MIN = 1_000, SEARCH_RADIUS_MAX = 50_000;
/** Ring distance (H3 res 8) that covers a radius in metres. */
export const ringsFor = (metres: number) => Math.max(1, Math.ceil(metres / 800));
/** Out-of-city dispatch charge: at most $100 (a typo guard; the amount itself is staff's). */
export const OUT_OF_CITY_MAX_CENTS = 10_000;

export const DEFAULT_CONFIG: DispatchConfig = {
  h3_resolution: 8,
  // res 8 average edge ~0.46 km (~0.8 km between cell centres): ring k reaches about k x 0.8 km.
  max_ring_k: 6, // default ~5 km; staff set the search radius per market (market_settings.dispatch.search_radius_m)
  top_n_for_matrix: 12,
  offer_timeout_sec: 40, // Mr. Kozah 2026-12-21: 40 s per driver, then the next closest
  acceptance_weight_sec: 10,
  max_offers: 5,
  // Several pickups per run (Mr. Kozah 2026-12-23): delivery time is not guaranteed to customers, so a pickup
  // on the way may add up to 15 min of driving and push another parcel's stop back by up to 30 min.
  max_batch_detour_sec: 900,
  max_existing_stop_delay_sec: 1800,
  batch_bonus_sec: 30,
  alternative_permit_penalty_sec: 600,
  chain_enabled: true,
  chain_radius_m: null,
  chain_max_remaining_sec: null,
  chain_dropoff_sec: 60,
  fleet_broadcast: true,
  fleet_broadcast_max: 50,
};
