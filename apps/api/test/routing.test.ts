import { describe, expect, it } from 'vitest';
import { GoogleRoutes, RoutingUnavailableError, roughRoute, routingFromEnv } from '../src/routing';
import { corsOrigins } from '../src/app';

const gatineau = { lat: 45.4765, lng: -75.7013 };
const ottawa = { lat: 45.4215, lng: -75.6972 };
const kanata = { lat: 45.3088, lng: -75.8987 };

function fakeFetch(handler: (url: string, body: any, headers: Record<string, string>) => { status?: number; json?: unknown }) {
  const calls: { url: string; body: any; headers: Record<string, string> }[] = [];
  const f = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    const headers = init.headers as Record<string, string>;
    calls.push({ url, body, headers });
    const r = handler(url, body, headers);
    return new Response(JSON.stringify(r.json ?? {}), { status: r.status ?? 200 });
  }) as unknown as typeof fetch;
  return { f, calls };
}

describe('GoogleRoutes', () => {
  it('prices a quote on the road route Google returns', async () => {
    const { f, calls } = fakeFetch(() => ({ json: { routes: [{ distanceMeters: 6123, duration: '742s' }] } }));
    const g = new GoogleRoutes('KEY', { fetchImpl: f });
    expect(await g.route(gatineau, ottawa)).toEqual({ distance_m: 6123, duration_s: 742 });
    expect(calls[0]!.url).toContain('computeRoutes');
    expect(calls[0]!.headers['x-goog-api-key']).toBe('KEY');
    expect(calls[0]!.headers['x-goog-fieldmask']).toBe('routes.distanceMeters,routes.duration');
    expect(calls[0]!.body.origin.location.latLng).toEqual({ latitude: gatineau.lat, longitude: gatineau.lng });
  });

  it('refuses to guess a price when Google fails', async () => {
    const bad = new GoogleRoutes('KEY', { fetchImpl: fakeFetch(() => ({ status: 403, json: { error: 'denied' } })).f });
    await expect(bad.route(gatineau, ottawa)).rejects.toBeInstanceOf(RoutingUnavailableError);
    const none = new GoogleRoutes('KEY', { fetchImpl: fakeFetch(() => ({ json: {} })).f });
    await expect(none.route(gatineau, ottawa)).rejects.toThrow(/no route/);
  });

  it('ranks with matrix ETAs, caches them, and marks unreachable pairs', async () => {
    const { f, calls } = fakeFetch((_u, body) => ({
      json: body.origins.map((_: unknown, i: number) => ({
        originIndex: i, destinationIndex: 0,
        ...(i === 1 ? { condition: 'ROUTE_NOT_FOUND' } : { condition: 'ROUTE_EXISTS', duration: `${(i + 1) * 100}s` }),
      })),
    }));
    const g = new GoogleRoutes('KEY', { fetchImpl: f });
    const m = await g.matrix([gatineau, kanata, ottawa], [ottawa]);
    expect(m).toEqual([[100], [Infinity], [0]]); // third origin is the destination itself: no call needed
    expect(calls[0]!.body.origins).toHaveLength(2);
    expect(calls[0]!.body.origins[0].waypoint.location.latLng).toBeDefined(); // the matrix wraps each point, computeRoutes does not
    expect(calls[0]!.headers['x-goog-fieldmask']).toContain('duration');
    // Second round: the reachable pair comes from the cache, only the unreachable one is asked again.
    await g.matrix([gatineau, kanata], [ottawa]);
    expect(calls).toHaveLength(2);
    expect(calls[1]!.body.origins).toHaveLength(1);
  });

  it('falls back to straight-line ETAs when the matrix call fails', async () => {
    const logs: string[] = [];
    const g = new GoogleRoutes('KEY', { fetchImpl: fakeFetch(() => ({ status: 500 })).f, log: (m) => logs.push(m) });
    const [[sec]] = (await g.matrix([kanata], [ottawa])) as [[number]];
    expect(sec).toBeGreaterThan(1000);
    expect(Number.isFinite(sec)).toBe(true);
    expect(logs[0]).toMatch(/straight-line/);
  });
});

describe('routingFromEnv', () => {
  it('uses Google when a key is set, the rough estimate in development otherwise', () => {
    expect(routingFromEnv({ GOOGLE_ROUTES_API_KEY: 'k' }).name).toBe('google');
    expect(routingFromEnv({}).routes).toBe(roughRoute);
  });
  it('will not price production quotes on straight lines by accident', () => {
    expect(() => routingFromEnv({ NODE_ENV: 'production' })).toThrow(/GOOGLE_ROUTES_API_KEY/);
    const logs: string[] = [];
    expect(routingFromEnv({ NODE_ENV: 'production', ROUTING_PROVIDER: 'rough' }, (m) => logs.push(m)).name).toBe('rough');
    expect(logs[0]).toMatch(/straight-line/);
    expect(() => routingFromEnv({ ROUTING_PROVIDER: 'osrm' })).toThrow(/Unknown/);
  });
});

describe('corsOrigins', () => {
  it('lists origins, and production must name them', () => {
    expect(corsOrigins({})).toBe('*');
    expect(corsOrigins({ CORS_ORIGIN: 'https://admin.example.ca/, https://app.example.ca' })).toEqual(['https://admin.example.ca', 'https://app.example.ca']);
    expect(() => corsOrigins({ NODE_ENV: 'production' })).toThrow(/CORS_ORIGIN/);
  });
});
