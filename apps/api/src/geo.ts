/**
 * Maps for the apps, through the API (`/v1/geo/*`), so the vendor key never ships inside an app.
 *
 *   GET /v1/geo/search?q=&lat=&lng=&locale=&session=   autocomplete (Suggestion[])
 *   GET /v1/geo/place/:id?label=&locale=&session=       suggestion → place with coordinates
 *   GET /v1/geo/reverse?lat=&lng=&locale=               map tap → address
 *   GET /v1/geo/route?from=lat,lng&to=lat,lng[&steps=1&locale=fr]  driving route (steps: turn-by-turn for drivers)
 *   GET /v1/geo/map?lat=&lng=&zoom=&w=&h=               base map image (bytes, proxied)
 *
 * Public (the rider picks addresses before signing in), but limited to the service area and
 * rate-limited per client IP, so a copied URL can't run up the bill the way a copied key could.
 *
 * GEO_PROVIDER = google | mapbox | demo. Default: google when GOOGLE_MAPS_API_KEY is set, else demo.
 * The server key needs Places API (New), Geocoding, Routes and Maps Static, restricted to the
 * server's IP address.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { GeoError, SERVICE_BBOX, createGeoProvider, type GeoProvider, type LatLng } from '@transpo/geo';

export interface GeoOptions {
  provider: GeoProvider;
  /** Requests per client IP per minute (all geo endpoints together; map images count too). */
  perMinute?: number;
  fetchImpl?: typeof fetch;
}

export function geoOptionsFromEnv(env: NodeJS.ProcessEnv): GeoOptions {
  const googleKey = env.GOOGLE_MAPS_API_KEY;
  const provider = env.GEO_PROVIDER ?? (googleKey ? 'google' : env.MAPBOX_TOKEN ? 'mapbox' : 'demo');
  if (env.NODE_ENV === 'production' && provider !== 'demo' && !(googleKey || env.MAPBOX_TOKEN)) {
    throw new Error(`GEO_PROVIDER=${provider} needs GOOGLE_MAPS_API_KEY (or MAPBOX_TOKEN).`);
  }
  return {
    provider: createGeoProvider({ provider, googleKey, mapboxToken: env.MAPBOX_TOKEN }),
    perMinute: env.GEO_RATE_PER_MINUTE ? Number(env.GEO_RATE_PER_MINUTE) : undefined,
  };
}

/** Fixed one-minute window per key. In memory: each API instance counts its own clients. */
class RateLimiter {
  private hits = new Map<string, { window: number; n: number }>();
  constructor(private perMinute: number) {}
  allow(key: string, now = Date.now()): boolean {
    const window = Math.floor(now / 60_000);
    const h = this.hits.get(key);
    if (!h || h.window !== window) {
      if (this.hits.size > 50_000) this.hits.clear();
      this.hits.set(key, { window, n: 1 });
      return true;
    }
    return ++h.n <= this.perMinute;
  }
}

// Service area plus a margin (a rider may search for a place just outside the two cities).
const [minLng, minLat, maxLng, maxLat] = SERVICE_BBOX;
const M = 0.25;
const inArea = (p: LatLng) => p.lat >= minLat - M && p.lat <= maxLat + M && p.lng >= minLng - M && p.lng <= maxLng + M;

const num = z.coerce.number().finite();
const Locale = z.enum(['fr', 'en']).optional();
const Session = z.string().regex(/^[A-Za-z0-9-]{8,64}$/).optional();
const Point = z.string().regex(/^-?\d+(\.\d+)?,-?\d+(\.\d+)?$/).transform((s) => {
  const [lat, lng] = s.split(',').map(Number);
  return { lat: lat!, lng: lng! };
});

const SearchQ = z.object({ q: z.string().trim().min(1).max(200), lat: num.optional(), lng: num.optional(), locale: Locale, session: Session });
const PlaceQ = z.object({ label: z.string().max(200).optional(), locale: Locale, session: Session });
const ReverseQ = z.object({ lat: num, lng: num, locale: Locale });
const RouteQ = z.object({ from: Point, to: Point, steps: z.coerce.number().int().min(0).max(1).optional(), locale: Locale });
const MapQ = z.object({
  lat: num, lng: num, zoom: z.coerce.number().int().min(8).max(18),
  w: z.coerce.number().int().min(32).max(1280), h: z.coerce.number().int().min(32).max(1280), night: z.enum(['0', '1']).optional(),
});

export function registerGeo(app: FastifyInstance, opts: GeoOptions) {
  const geo = opts.provider;
  const limiter = new RateLimiter(opts.perMinute ?? 120);
  const f = opts.fetchImpl ?? ((input: Parameters<typeof fetch>[0], init?: RequestInit) => fetch(input, init));

  /** Sends 429 / 400 and returns null when the request can't go to the vendor. */
  function guard<T extends z.ZodTypeAny>(req: FastifyRequest, reply: FastifyReply, schema: T): z.infer<T> | null {
    if (!limiter.allow(req.ip)) {
      reply.status(429).header('retry-after', '60').send({ error: 'rate_limited' });
      return null;
    }
    const parsed = schema.safeParse(req.query);
    if (!parsed.success) {
      reply.status(400).send({ error: 'invalid_request', issues: parsed.error.issues });
      return null;
    }
    return parsed.data;
  }
  const outside = (reply: FastifyReply) => reply.status(422).send({ error: 'outside_service_area' });
  async function vendor<T>(reply: FastifyReply, run: () => Promise<T>) {
    try {
      return await run();
    } catch (e) {
      if (e instanceof GeoError && e.code === 'not_found') return reply.status(404).send({ error: 'not_found' });
      app.log.warn({ err: (e as Error).message }, 'maps vendor error');
      return reply.status(502).send({ error: 'maps_unavailable' });
    }
  }

  app.get('/v1/geo/search', async (req, reply) => {
    const p = guard(req, reply, SearchQ);
    if (!p) return reply;
    const near = p.lat !== undefined && p.lng !== undefined ? { lat: p.lat, lng: p.lng } : undefined;
    if (near && !inArea(near)) return outside(reply);
    return vendor(reply, () => geo.search(p.q, { near, locale: p.locale, session: p.session }));
  });

  app.get('/v1/geo/place/:id', async (req, reply) => {
    const p = guard(req, reply, PlaceQ);
    if (!p) return reply;
    const id = (req.params as { id: string }).id;
    if (!id || id.length > 300) return reply.status(400).send({ error: 'invalid_request' });
    return vendor(reply, () => geo.resolve({ id, label: p.label ?? '' }, { locale: p.locale, session: p.session }));
  });

  app.get('/v1/geo/reverse', async (req, reply) => {
    const p = guard(req, reply, ReverseQ);
    if (!p) return reply;
    if (!inArea(p)) return outside(reply);
    return vendor(reply, () => geo.reverse({ lat: p.lat, lng: p.lng }, { locale: p.locale }));
  });

  app.get('/v1/geo/route', async (req, reply) => {
    const p = guard(req, reply, RouteQ);
    if (!p) return reply;
    if (!inArea(p.from) || !inArea(p.to)) return outside(reply);
    return vendor(reply, () => geo.route(p.from, p.to, p.steps ? { steps: true, locale: p.locale } : {}));
  });

  app.get('/v1/geo/map', async (req, reply) => {
    const p = guard(req, reply, MapQ);
    if (!p) return reply;
    if (!inArea(p)) return outside(reply);
    const url = geo.mapImageUrl({ center: { lat: p.lat, lng: p.lng }, zoom: p.zoom, width: p.w, height: p.h, night: p.night === '1' });
    if (!url) return reply.status(404).send({ error: 'no_map_tiles' });
    let res: Response;
    try { res = await f(url); } catch (e) {
      app.log.warn({ err: (e as Error).message }, 'map image fetch failed');
      return reply.status(502).send({ error: 'maps_unavailable' });
    }
    if (!res.ok) {
      app.log.warn({ status: res.status }, 'map image vendor error');
      return reply.status(502).send({ error: 'maps_unavailable' });
    }
    const body = Buffer.from(await res.arrayBuffer());
    return reply
      .header('content-type', res.headers.get('content-type') ?? 'image/png')
      // Keep the vendor's own caching rules (its terms limit how long map images may be kept).
      .header('cache-control', res.headers.get('cache-control') ?? 'private, max-age=3600')
      .send(body);
  });
}
