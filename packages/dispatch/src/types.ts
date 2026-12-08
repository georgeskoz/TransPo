export interface LatLng { lat: number; lng: number }

export type ActiveMode = 'offline' | 'taxi' | 'parcel' | 'both';

export interface Stop extends LatLng {
  kind: 'pickup' | 'dropoff';
  parcel_id: string;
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
}

export type OfferResult = 'accepted' | 'declined' | 'timeout';

export interface OfferPayload { trip_id: string; eta_sec: number; batched?: boolean }

export interface OfferChannel {
  offer(driverId: string, payload: OfferPayload, timeoutSec: number): Promise<OfferResult>;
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
}

export const DEFAULT_CONFIG: DispatchConfig = {
  h3_resolution: 8,
  max_ring_k: 5, // res 8 average edge ~0.46 km, so k=5 reaches roughly 4 km
  top_n_for_matrix: 12,
  offer_timeout_sec: 15,
  acceptance_weight_sec: 10,
  max_offers: 5,
  max_batch_detour_sec: 480,
  max_existing_stop_delay_sec: 600,
  batch_bonus_sec: 30,
  alternative_permit_penalty_sec: 600,
};
