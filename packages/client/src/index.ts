/**
 * Typed client for the TransPo API, shared by the rider app, driver app and admin portal.
 * When no API URL is configured, the client runs in demo mode: quotes are computed locally
 * with the real pricing engine and the seed tariffs, so the apps can be tried without a server.
 */
import { quote as priceQuote, mergeTaxRules, selectTariff, presets, type Quote } from '@transpo/pricing';
import type { OnboardingSchema, FieldError, SubmissionValue } from '@transpo/onboarding';

export type { Quote } from '@transpo/pricing';
export type { OnboardingSchema, Field, FieldError, SubmissionValue } from '@transpo/onboarding';
export * from './i18n';
export * from './format';

export interface LatLng { lat: number; lng: number }
export interface Place extends LatLng { label: string; side: 'QC' | 'ON' }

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
  has_document: boolean;
  content_type: string | null;
  review_note: string | null;
}

/** Where to PUT a document photo; the URL is single-use and expires in minutes. */
export interface DocumentUpload {
  storage_key: string;
  url: string;
  method: 'PUT';
  headers: Record<string, string>;
  expires_at: string;
  max_bytes: number;
}

/** Latest status of each document the driver has sent. */
export interface DriverDocument {
  id: string;
  jurisdiction_code: string;
  permit_type: string;
  verified_status: 'pending' | 'verified' | 'rejected' | 'expired';
  review_note: string | null;
  /** The driver's own file; re-sent as-is so a resubmission keeps documents already on file. */
  storage_key: string | null;
  issued_at: string | null;
  expires_at: string | null;
  created_at: string;
}

/** A file picked on the device: a URI fetch() can read (file://, content://, blob:, data:). */
export interface LocalFile { uri: string; content_type: string }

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

export type AppRole = 'rider' | 'driver' | 'admin';

export interface Account {
  id: string;
  phone: string | null;
  email: string | null;
  full_name: string | null;
  locale: 'fr-CA' | 'en-CA';
  staff_role: 'admin' | 'reviewer' | null;
  driver_id: string | null;
}

export interface Session {
  access_token: string;
  refresh_token: string;
  /** Epoch ms when the access token stops working. */
  expires_at: number;
  role: AppRole;
  user: Account;
}

export interface OtpChallenge {
  challenge_id: string;
  channel: 'sms' | 'email';
  expires_in: number;
  /** Development servers and demo mode only. */
  dev_code?: string;
}

/** Where the app keeps the session: secure storage on phones, localStorage on the web. */
export interface SessionStore {
  load(): Promise<Session | null> | Session | null;
  save(s: Session | null): Promise<void> | void;
}

/** Keeps the session in memory only (tests, server-side). */
export function memoryStore(initial: Session | null = null): SessionStore {
  let s = initial;
  return { load: () => s, save: (x) => { s = x; } };
}

export interface ClientOptions {
  baseUrl?: string;
  /** Which app this is. Sign-in only opens sessions for this role. */
  role?: AppRole;
  store?: SessionStore;
  /** Called when the session ends (sign-out, expiry, revoked). */
  onSignedOut?: () => void;
  fetchImpl?: typeof fetch;
}

/** Code accepted by demo mode. */
export const DEMO_CODE = '123456';

export function createClient(opts: ClientOptions = {}) {
  const base = opts.baseUrl?.replace(/\/$/, '');
  const f = opts.fetchImpl ?? fetch;
  const demo = !base;
  const role: AppRole = opts.role ?? 'rider';
  const store = opts.store ?? memoryStore();
  let refreshing: Promise<Session | null> | null = null;

  type TokenResponse = Omit<Session, 'expires_at'> & { expires_in: number };
  const toSession = (r: TokenResponse): Session => ({
    access_token: r.access_token, refresh_token: r.refresh_token, role: r.role, user: r.user,
    expires_at: Date.now() + r.expires_in * 1000,
  });

  async function raw<T>(path: string, init: RequestInit = {}, token?: string): Promise<{ res: Response; body: T & { error?: string; detail?: string } }> {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (token) headers.authorization = `Bearer ${token}`;
    const res = await f(`${base}${path}`, { ...init, headers: { ...headers, ...(init.headers as Record<string, string>) } });
    const body = res.status === 204 ? ({} as never) : await res.json().catch(() => ({}));
    return { res, body };
  }

  async function endSession() {
    await store.save(null);
    opts.onSignedOut?.();
  }

  /** One refresh at a time: parallel requests share it, since a reused refresh token ends the session. */
  function refresh(): Promise<Session | null> {
    refreshing ??= (async () => {
      const current = await store.load();
      if (!current) return null;
      const { res, body } = await raw<TokenResponse>('/v1/auth/refresh', { method: 'POST', body: JSON.stringify({ refresh_token: current.refresh_token }) });
      if (res.ok) {
        const next = toSession(body);
        await store.save(next);
        return next;
      }
      if (res.status === 401 || res.status === 403) await endSession();
      return null; // network or server error: keep the session and try again later
    })().finally(() => { refreshing = null; });
    return refreshing;
  }

  async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
    let session = await store.load();
    if (session && session.expires_at - Date.now() < 30_000) session = (await refresh()) ?? session;
    let { res, body } = await raw<T>(path, init, session?.access_token);
    if (res.status === 401 && session) {
      const next = await refresh();
      if (next) ({ res, body } = await raw<T>(path, init, next.access_token));
    }
    if (!res.ok) throw new ApiError(res.status, body.error ?? 'request_failed', body.detail);
    return body as T;
  }

  async function demoSignIn(dest: { phone?: string; email?: string }): Promise<Session> {
    const s: Session = {
      access_token: 'demo', refresh_token: 'demo', expires_at: Date.now() + 365 * 86_400_000, role,
      user: { id: `demo-${role}`, phone: dest.phone ?? null, email: dest.email ?? null, full_name: null, locale: 'fr-CA', staff_role: role === 'admin' ? 'admin' : null, driver_id: role === 'driver' ? demoDriver.id : null },
    };
    await store.save(s);
    return s;
  }

  return {
    demo,
    role,
    auth: {
      /** Sends a 6-digit code by SMS (phone) or email. */
      async start(dest: { phone: string } | { email: string }, locale: 'fr-CA' | 'en-CA' = 'fr-CA'): Promise<OtpChallenge> {
        if (demo) return { challenge_id: '00000000-0000-4000-8000-000000000000', channel: 'phone' in dest ? 'sms' : 'email', expires_in: 600, dev_code: DEMO_CODE };
        const { res, body } = await raw<OtpChallenge>('/v1/auth/otp/start', { method: 'POST', body: JSON.stringify({ ...dest, role, locale }) });
        if (!res.ok) throw new ApiError(res.status, body.error ?? 'request_failed', body.detail);
        return body;
      },
      /** Trades the code for a session and stores it. */
      async verify(challenge: OtpChallenge, code: string, dest?: { phone?: string; email?: string }): Promise<Session> {
        if (demo) {
          if (code.trim() !== DEMO_CODE) throw new ApiError(400, 'wrong_code');
          return demoSignIn(dest ?? {});
        }
        const { res, body } = await raw<TokenResponse>('/v1/auth/otp/verify', { method: 'POST', body: JSON.stringify({ challenge_id: challenge.challenge_id, code: code.trim() }) });
        if (!res.ok) throw new ApiError(res.status, body.error ?? 'request_failed', body.detail);
        const s = toSession(body);
        await store.save(s);
        return s;
      },
      /** The stored session, refreshed if its access token has expired. Null when signed out. */
      async restore(): Promise<Session | null> {
        const s = await store.load();
        if (!s || demo || s.expires_at > Date.now() + 30_000) return s;
        return (await refresh()) ?? (await store.load());
      },
      async signOut(): Promise<void> {
        const s = await store.load();
        if (s && !demo) await raw('/v1/auth/logout', { method: 'POST', body: '{}' }, s.access_token).catch(() => undefined);
        await endSession();
      },
      async me(): Promise<{ role: AppRole; user: Account }> {
        if (demo) {
          const s = await store.load();
          if (!s) throw new ApiError(401, 'unauthenticated');
          return { role: s.role, user: s.user };
        }
        return call('/v1/me');
      },
      async updateProfile(p: { full_name?: string; locale?: 'fr-CA' | 'en-CA' }): Promise<{ role: AppRole; user: Account }> {
        const s = await store.load();
        if (demo) {
          if (!s) throw new ApiError(401, 'unauthenticated');
          const next = { ...s, user: { ...s.user, ...p } };
          await store.save(next);
          return { role: next.role, user: next.user };
        }
        const r = await call<{ role: AppRole; user: Account }>('/v1/me', { method: 'PATCH', body: JSON.stringify(p) });
        if (s) await store.save({ ...s, user: r.user });
        return r;
      },
    },
    quote(req: QuoteRequest): Promise<QuoteResponse> {
      return demo ? Promise.resolve(demoQuote(req)) : call('/v1/quotes', { method: 'POST', body: JSON.stringify(req) });
    },
    createTrip(req: TripRequest): Promise<Trip> {
      if (demo) {
        const q = demoQuote(req);
        return Promise.resolve({
          id: `demo-${Date.now()}`, service_type: req.service_type, status: 'requested', total_cents: q.estimate.total_cents,
          requested_at: new Date().toISOString(), delivery_pin: req.parcel ? String(1000 + Math.floor(Math.random() * 9000)) : undefined,
        });
      }
      return call('/v1/trips', { method: 'POST', body: JSON.stringify(req) });
    },
    /** New drivers pick a class once; the account then waits for review. */
    createDriver(p: { driver_class: DriverProfile['driver_class']; vehicle_type?: string }): Promise<DriverProfile> {
      return demo ? Promise.resolve({ ...demoDriver, driver_class: p.driver_class }) : call('/v1/drivers', { method: 'POST', body: JSON.stringify(p) });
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
    /** Uploads a document photo or PDF straight to private storage and returns its storage key. */
    async uploadDocument(fieldKey: string, file: LocalFile): Promise<{ storage_key: string }> {
      if (demo) return { storage_key: `demo/${fieldKey}/${Date.now()}` };
      const up = await call<DocumentUpload>('/v1/drivers/me/documents/upload-url', {
        method: 'POST', body: JSON.stringify({ field_key: fieldKey, content_type: file.content_type }),
      });
      const blob = await (await f(file.uri)).blob();
      if (blob.size > up.max_bytes) throw new ApiError(413, 'file_too_large');
      const target = up.url.startsWith('/') ? `${base}${up.url}` : up.url; // local dev store is served by the API
      const res = await f(target, { method: up.method, headers: up.headers, body: blob });
      if (!res.ok) throw new ApiError(res.status, 'upload_failed');
      return { storage_key: up.storage_key };
    },
    myDocuments(): Promise<DriverDocument[]> {
      return demo ? Promise.resolve([]) : call('/v1/drivers/me/documents');
    },
    admin: {
      tariffs: (): Promise<TariffRow[]> => call('/v1/admin/tariffs'),
      pendingPermits: (): Promise<PendingPermit[]> => call('/v1/admin/permits?status=pending'),
      verifyPermit: (id: string, decision: 'verified' | 'rejected', extra: { expires_at?: string; note?: string } = {}) =>
        call<{ id: string; verified_status: string; taxi_unlocked: boolean }>(`/v1/admin/permits/${id}/verify`, { method: 'POST', body: JSON.stringify({ decision, ...extra }) }),
      /** Short-lived link to view a permit's document. */
      permitDocument: (id: string) =>
        call<{ url: string; expires_at: string; content_type: string | null }>(`/v1/admin/permits/${id}/document`),
      /** Resolves a document URL from permitDocument for use in <img>/<a>. */
      absoluteUrl: (url: string) => (url.startsWith('/') ? `${base}${url}` : url),
    },
  };
}

export type TransPoClient = ReturnType<typeof createClient>;

/** Well-known places for quick picks and demo mode. */
export const PLACES: Place[] = [
  { label: 'Casino du Lac-Leamy', lat: 45.4416, lng: -75.7314, side: 'QC' },
  { label: 'Musée canadien de l’histoire', lat: 45.43, lng: -75.7092, side: 'QC' },
  { label: 'Parliament Hill', lat: 45.4236, lng: -75.7009, side: 'ON' },
  { label: 'Rideau Centre', lat: 45.4255, lng: -75.6925, side: 'ON' },
  { label: 'Ottawa Airport (YOW)', lat: 45.3225, lng: -75.6692, side: 'ON' },
  { label: 'Lansdowne Park', lat: 45.4019, lng: -75.6835, side: 'ON' },
];

// ----------------------------------------------------------------------------- demo mode
const demoDriver: DriverProfile = {
  id: 'demo-driver', driver_class: 'taxi_and_delivery', can_drive_taxi: true, can_deliver_parcel: true,
  active_mode: 'offline', status: 'approved', vehicle_type: 'car',
};

/** Demo only: Quebec when north of the river near downtown. The real API uses PostGIS. */
function demoSide(p: LatLng): 'QC' | 'ON' {
  return p.lat > 45.4275 + (p.lng + 75.7) * 0.25 ? 'QC' : 'ON';
}

function haversineM(a: LatLng, b: LatLng) {
  const R = 6_371_000, r = (x: number) => (x * Math.PI) / 180;
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function demoQuote(req: QuoteRequest): QuoteResponse {
  const side = demoSide(req.pickup);
  const at = req.requested_at ? new Date(req.requested_at) : new Date();
  const distance_m = Math.round(haversineM(req.pickup, req.dropoff) * 1.3);
  const duration_s = Math.round((distance_m / 1000 / 30) * 3600);
  const p = presets;
  const chain = side === 'QC'
    ? { codes: ['CA-QC-GATINEAU', 'CA-QC', 'CA'], tariffs: [[], [p.CTQ_DAY, p.CTQ_NIGHT], [p.PARCEL_DAY, p.PARCEL_NIGHT]], tax: [null, p.QC_TAX, null] }
    : { codes: ['CA-ON-OTTAWA', 'CA-ON', 'CA'], tariffs: [[p.OTTAWA_TAXI], [], [p.PARCEL_DAY, p.PARCEL_NIGHT]], tax: [p.OTTAWA_TAX, p.ON_TAX, null] };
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
