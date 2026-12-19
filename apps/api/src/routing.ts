import { StraightLineEta, haversineM, type EtaProvider, type LatLng } from '@transpo/dispatch';

/** Road distance/duration between two points. Used to price quotes, so it must be a real road route in production. */
export interface RouteProvider {
  route(a: LatLng, b: LatLng): Promise<{ distance_m: number; duration_s: number }>;
}

/**
 * Road distance/duration through several points in order (pickup, stops, drop-off): the legs
 * are routed one by one and added up, so any provider works.
 */
export async function routeThrough(r: RouteProvider, points: LatLng[]): Promise<{ distance_m: number; duration_s: number }> {
  if (points.length <= 2) return r.route(points[0]!, points[points.length - 1]!);
  const legs = await Promise.all(points.slice(1).map((b, i) => r.route(points[i]!, b)));
  return legs.reduce((a, l) => ({ distance_m: a.distance_m + l.distance_m, duration_s: a.duration_s + l.duration_s }), { distance_m: 0, duration_s: 0 });
}

/** The routing service could not answer. Quotes fail with 503 rather than price a guess. */
export class RoutingUnavailableError extends Error {
  constructor(message: string) { super(message); this.name = 'RoutingUnavailableError'; }
}

/** Fallback for development: straight line x 1.3 at 30 km/h. Never use for billing. */
export const roughRoute: RouteProvider = {
  async route(a, b) {
    const d = haversineM(a, b) * 1.3;
    return { distance_m: Math.round(d), duration_s: Math.round((d / 1000 / 30) * 3600) };
  },
};

const ROUTES_URL = 'https://routes.googleapis.com/directions/v2:computeRoutes';
const MATRIX_URL = 'https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix';
/** Google's limit for driving matrices is 625 elements; dispatch pools are far smaller. */
const MAX_ELEMENTS = 625;

/** computeRoutes takes a bare waypoint as origin/destination; computeRouteMatrix wraps each one in { waypoint }. */
const place = (p: LatLng) => ({ location: { latLng: { latitude: p.lat, longitude: p.lng } } });
const waypoint = (p: LatLng) => ({ waypoint: place(p) });
const seconds = (d: unknown) => (typeof d === 'string' && d.endsWith('s') ? Number(d.slice(0, -1)) : NaN);

/**
 * Google Routes API: computeRoutes for quotes, computeRouteMatrix for dispatch ETAs.
 * Traffic-aware driving. Matrix answers are cached briefly (~110 m cells, 60 s) because the
 * same drivers are ranked again on each matching round.
 */
export class GoogleRoutes implements RouteProvider, EtaProvider {
  private cache = new Map<string, { at: number; sec: number }>();

  constructor(
    private key: string,
    private opts: { fetchImpl?: typeof fetch; log?: (msg: string, err?: unknown) => void; timeoutMs?: number; cacheMs?: number; now?: () => number } = {},
  ) {}

  private async post(url: string, fieldMask: string, body: unknown): Promise<unknown> {
    const f = this.opts.fetchImpl ?? fetch;
    const res = await f(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': this.key, 'x-goog-fieldmask': fieldMask },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.opts.timeoutMs ?? 4000),
    });
    if (!res.ok) throw new RoutingUnavailableError(`google routes ${res.status}: ${(await res.text()).slice(0, 300)}`);
    return res.json();
  }

  async route(a: LatLng, b: LatLng) {
    let json: { routes?: { distanceMeters?: number; duration?: string }[] };
    try {
      json = (await this.post(ROUTES_URL, 'routes.distanceMeters,routes.duration', {
        origin: place(a), destination: place(b), travelMode: 'DRIVE', routingPreference: 'TRAFFIC_AWARE',
      })) as typeof json;
    } catch (e) {
      throw e instanceof RoutingUnavailableError ? e : new RoutingUnavailableError(`google routes: ${(e as Error).message}`);
    }
    const r = json.routes?.[0];
    const sec = seconds(r?.duration);
    if (!r || !Number.isFinite(sec)) throw new RoutingUnavailableError('google routes: no route between these points');
    // Same point (or a few metres apart): Google omits distanceMeters.
    return { distance_m: Math.round(r.distanceMeters ?? 0), duration_s: Math.round(sec) };
  }

  private cell = (p: LatLng) => `${p.lat.toFixed(3)},${p.lng.toFixed(3)}`;

  async matrix(origins: LatLng[], destinations: LatLng[]): Promise<number[][]> {
    const now = this.opts.now?.() ?? Date.now();
    const ttl = this.opts.cacheMs ?? 60_000;
    const out = origins.map(() => destinations.map(() => NaN));
    const missing: [number, number][] = [];
    origins.forEach((o, i) => destinations.forEach((d, j) => {
      if (haversineM(o, d) < 30) { out[i]![j] = 0; return; }
      const hit = this.cache.get(`${this.cell(o)}>${this.cell(d)}`);
      if (hit && now - hit.at < ttl) out[i]![j] = hit.sec;
      else missing.push([i, j]);
    }));
    if (missing.length === 0) return out;

    const oi = [...new Set(missing.map(([i]) => i))];
    const di = [...new Set(missing.map(([, j]) => j))];
    try {
      if (oi.length * di.length > MAX_ELEMENTS) throw new RoutingUnavailableError(`matrix too large (${oi.length}x${di.length})`);
      const rows = (await this.post(MATRIX_URL, 'originIndex,destinationIndex,duration,condition', {
        origins: oi.map((i) => waypoint(origins[i]!)),
        destinations: di.map((j) => waypoint(destinations[j]!)),
        travelMode: 'DRIVE', routingPreference: 'TRAFFIC_AWARE',
      })) as { originIndex?: number; destinationIndex?: number; duration?: string; condition?: string }[];
      for (const el of Array.isArray(rows) ? rows : []) {
        const i = oi[el.originIndex ?? 0]!, j = di[el.destinationIndex ?? 0]!;
        // No road route (condition ROUTE_NOT_FOUND) stays Infinity, so dispatch skips that driver.
        const sec = el.condition === 'ROUTE_EXISTS' ? seconds(el.duration) : Infinity;
        out[i]![j] = sec;
        if (Number.isFinite(sec)) this.cache.set(`${this.cell(origins[i]!)}>${this.cell(destinations[j]!)}`, { at: now, sec });
      }
      if (this.cache.size > 20_000) this.cache.clear();
    } catch (e) {
      this.opts.log?.('google route matrix failed, using straight-line ETAs', e);
    }
    // Anything Google did not answer (error, timeout, missing element): straight-line estimate,
    // so a routing outage slows matching down instead of stopping it.
    const fallback = await new StraightLineEta(30).matrix(origins, destinations);
    return out.map((row, i) => row.map((v, j) => (Number.isNaN(v) ? fallback[i]![j]! * 1.3 : v)));
  }
}

export interface Routing { routes: RouteProvider; eta?: EtaProvider; name: string }

/**
 * ROUTING_PROVIDER = google | rough. Default: google when GOOGLE_ROUTES_API_KEY is set, else rough.
 * Production refuses rough unless ROUTING_PROVIDER=rough is set on purpose (e.g. a staging demo),
 * because quotes priced on straight lines are wrong.
 */
export function routingFromEnv(env: Record<string, string | undefined> = process.env, log?: (msg: string, err?: unknown) => void): Routing {
  const key = env.GOOGLE_ROUTES_API_KEY;
  const provider = env.ROUTING_PROVIDER || (key ? 'google' : env.NODE_ENV === 'production' ? 'google' : 'rough');
  if (provider === 'google') {
    if (!key) throw new Error('Set GOOGLE_ROUTES_API_KEY (Google Routes API, server key) or ROUTING_PROVIDER=rough. Production prices quotes on real road routes.');
    const g = new GoogleRoutes(key, { log });
    return { routes: g, eta: g, name: 'google' };
  }
  if (provider === 'rough') {
    if (env.NODE_ENV === 'production') log?.('ROUTING_PROVIDER=rough in production: quotes use straight-line distance x 1.3. Do not take real bookings like this.');
    return { routes: roughRoute, name: 'rough' };
  }
  throw new Error(`Unknown ROUTING_PROVIDER "${provider}" (use google or rough).`);
}
