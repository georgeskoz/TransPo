/**
 * Typed client for the TransPo API, shared by the rider app, driver app and admin portal.
 * When no API URL is configured, the client runs in demo mode: quotes are computed locally
 * with the real pricing engine and the seed tariffs, so the apps can be tried without a server.
 */
import { quote as priceQuote, mergeTaxRules, selectTariff, presets, type Quote } from '@transpo/pricing';
import type { OnboardingSchema, FieldError, SubmissionValue } from '@transpo/onboarding';
import { GAZETTEER, haversineM, resolveJurisdiction, type GeoPlace, type LatLng } from '@transpo/geo';

export type { Quote } from '@transpo/pricing';
export type { OnboardingSchema, Field, FieldError, SubmissionValue } from '@transpo/onboarding';
export * from './i18n';
export * from './format';

export type { LatLng } from '@transpo/geo';

/** A trip end with its resolved jurisdiction (most specific code first). */
export interface Place extends LatLng {
  label: string;
  address?: string;
  side: 'QC' | 'ON';
  city: 'Gatineau' | 'Ottawa';
  jurisdiction: string[];
}

/** Attaches the jurisdiction to a searched or tapped place; null when it is outside the service area. */
export function toPlace(p: GeoPlace): Place | null {
  const j = resolveJurisdiction(p);
  return j ? { label: p.label, address: p.address, lat: p.lat, lng: p.lng, side: j.side, city: j.city, jurisdiction: j.codes } : null;
}

export type ServiceType = 'taxi' | 'parcel';
export type DriverMode = 'offline' | 'taxi' | 'parcel' | 'both';
export type ParcelSize = 'small' | 'medium' | 'large';

export interface QuoteRequest {
  service_type: ServiceType;
  /** 'ptc' = booked in the app with the price shown upfront; 'taxi' = metered. */
  operator_type?: 'taxi' | 'ptc';
  pickup: LatLng;
  dropoff: LatLng;
  requested_at?: string;
  conditions?: string[];
  tip_rate?: number;
}

export interface QuoteResponse {
  jurisdiction: string[];
  route: { distance_m: number; duration_s: number };
  estimate: Quote;
}

export interface TripRequest extends QuoteRequest {
  scheduled_for?: string;
  parcel?: { size: ParcelSize; weight_kg: number; recipient_name: string; recipient_phone: string; instructions?: string; is_express?: boolean };
}

export interface Trip {
  id: string;
  service_type: ServiceType;
  status: 'requested' | 'matched' | 'arrived' | 'in_progress' | 'picked_up' | 'completed' | 'cancelled' | 'unfulfilled';
  total_cents: number;
  pickup_address?: string;
  dropoff_address?: string;
  requested_at: string;
  /** Parcels only: PIN the recipient gives the courier. Returned once at creation. */
  delivery_pin?: string;
}

export interface DriverProfile {
  id: string;
  driver_class: 'taxi_and_delivery' | 'delivery_only';
  can_drive_taxi: boolean;
  can_deliver_parcel: boolean;
  active_mode: DriverMode;
  status: 'pending_review' | 'approved' | 'suspended';
  vehicle_type: string;
}

export interface PendingPermit {
  id: string;
  driver_id: string;
  driver_name: string | null;
  jurisdiction_code: string;
  permit_type: string;
  expires_at: string | null;
  created_at: string;
}

export interface TariffRow {
  id: string;
  jurisdiction_code: string;
  service_type: ServiceType;
  period: string;
  window_start: string;
  window_end: string;
  base_fare_cents: number;
  per_km_cents: number;
  per_min_wait_cents: number;
  taxes_included: boolean;
  max_surge_multiplier: number;
  multiplier: number;
  version: number;
}

export class ApiError extends Error {
  constructor(public status: number, public code: string, public detail?: string) {
    super(detail ?? code);
  }
}

export interface ClientOptions {
  baseUrl?: string;
  /** Returns the session token, or the driver id in development. */
  getAuth?: () => string | undefined;
  /** Rider id until real sign-in exists. */
  getUserId?: () => string | undefined;
  fetchImpl?: typeof fetch;
}

export function createClient(opts: ClientOptions = {}) {
  const base = opts.baseUrl?.replace(/\/$/, '');
  const f = opts.fetchImpl ?? fetch;
  const demo = !base;

  async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    const auth = opts.getAuth?.();
    if (auth) headers['x-driver-id'] = auth; // TODO(auth): bearer token
    const user = opts.getUserId?.();
    if (user) headers['x-user-id'] = user;
    const res = await f(`${base}${path}`, { ...init, headers: { ...headers, ...(init.headers as Record<string, string>) } });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(res.status, body.error ?? 'request_failed', body.detail);
    return body as T;
  }

  return {
    demo,
    quote(req: QuoteRequest): Promise<QuoteResponse> {
      return demo ? Promise.resolve().then(() => demoQuote(req)) : call('/v1/quotes', { method: 'POST', body: JSON.stringify(req) });
    },
    createTrip(req: TripRequest): Promise<Trip> {
      if (demo) {
        let q: QuoteResponse;
        try { q = demoQuote(req); } catch (e) { return Promise.reject(e); }
        return Promise.resolve({
          id: `demo-${Date.now()}`, service_type: req.service_type, status: 'requested', total_cents: q.estimate.total_cents,
          requested_at: new Date().toISOString(), delivery_pin: req.parcel ? String(1000 + Math.floor(Math.random() * 9000)) : undefined,
        });
      }
      return call('/v1/trips', { method: 'POST', body: JSON.stringify(req) });
    },
    getDriver(): Promise<DriverProfile> {
      return demo ? Promise.resolve({ ...demoDriver }) : call('/v1/drivers/me');
    },
    async setMode(mode: DriverMode): Promise<{ active_mode: DriverMode }> {
      if (!demo) return call('/v1/drivers/me/mode', { method: 'POST', body: JSON.stringify({ mode }) });
      if ((mode === 'taxi' || mode === 'both') && !demoDriver.can_drive_taxi) {
        throw new ApiError(403, demoDriver.driver_class === 'delivery_only' ? 'taxi_not_permitted' : 'taxi_not_approved');
      }
      demoDriver.active_mode = mode;
      return { active_mode: mode };
    },
    onboardingSchema(at: LatLng, driverClass: DriverProfile['driver_class']): Promise<OnboardingSchema> {
      return call(`/v1/onboarding/schema?lat=${at.lat}&lng=${at.lng}&class=${driverClass}`);
    },
    submitOnboarding(at: LatLng, driverClass: DriverProfile['driver_class'], values: Record<string, SubmissionValue>): Promise<{ errors: FieldError[] }> {
      return call('/v1/onboarding/submissions', { method: 'POST', body: JSON.stringify({ ...at, class: driverClass, values }) });
    },
    admin: {
      tariffs: (): Promise<TariffRow[]> => call('/v1/admin/tariffs'),
      pendingPermits: (): Promise<PendingPermit[]> => call('/v1/admin/permits?status=pending'),
      verifyPermit: (id: string, decision: 'verified' | 'rejected') =>
        call<{ id: string; verified_status: string; taxi_unlocked: boolean }>(`/v1/admin/permits/${id}/verify`, { method: 'POST', body: JSON.stringify({ decision }) }),
    },
  };
}

export type TransPoClient = ReturnType<typeof createClient>;

/** Well-known places for quick picks and demo mode. */
export const PLACES: Place[] = GAZETTEER.map((p) => toPlace(p)!).filter(Boolean);

// ----------------------------------------------------------------------------- demo mode
const demoDriver: DriverProfile = {
  id: 'demo-driver', driver_class: 'taxi_and_delivery', can_drive_taxi: true, can_deliver_parcel: true,
  active_mode: 'offline', status: 'approved', vehicle_type: 'car',
};


export function demoQuote(req: QuoteRequest): QuoteResponse {
  const j = resolveJurisdiction(req.pickup);
  if (!j) throw new ApiError(422, 'outside_service_area');
  const side = j.side;
  const at = req.requested_at ? new Date(req.requested_at) : new Date();
  const distance_m = Math.round(haversineM(req.pickup, req.dropoff) * 1.3);
  const duration_s = Math.round((distance_m / 1000 / 30) * 3600);
  const p = presets;
  const chain = side === 'QC'
    ? { codes: j.codes, tariffs: [[], [p.CTQ_DAY, p.CTQ_NIGHT], [p.PARCEL_DAY, p.PARCEL_NIGHT]], tax: [null, p.QC_TAX, null] }
    : { codes: j.codes, tariffs: [[p.OTTAWA_TAXI], [], [p.PARCEL_DAY, p.PARCEL_NIGHT]], tax: [p.OTTAWA_TAX, p.ON_TAX, null] };
  const tariff = selectTariff(chain.tariffs, req.service_type, at, 'America/Toronto');
  const estimate = priceQuote(tariff, mergeTaxRules(chain.tax), {
    service_type: req.service_type,
    operator_type: req.operator_type ?? 'ptc',
    distance_m,
    wait_seconds: 0,
    conditions: req.conditions,
    tip_rate: req.tip_rate,
  });
  return { jurisdiction: chain.codes, route: { distance_m, duration_s }, estimate };
}
