// Maps through the API: the vendor key stays on the server (no database needed).
import { afterAll, describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import { apiProvider, googleProvider } from '@transpo/geo';
import { registerGeo } from '../src/geo';

/** Fake Google: records every call and answers like the real APIs. */
function fakeGoogle() {
  const calls: { url: string; body?: unknown; headers: Record<string, string> }[] = [];
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined, headers: (init?.headers ?? {}) as Record<string, string> });
    const j = (x: unknown) => new Response(JSON.stringify(x), { status: 200, headers: { 'content-type': 'application/json' } });
    if (url.includes('places:autocomplete')) {
      return j({ suggestions: [{ placePrediction: { placeId: 'abc', text: { text: 'Rideau Centre, Ottawa' }, structuredFormat: { mainText: { text: 'Rideau Centre' }, secondaryText: { text: 'Ottawa, ON' } } } }] });
    }
    if (url.includes('/v1/places/')) return j({ displayName: { text: 'Rideau Centre' }, formattedAddress: '50 Rideau St, Ottawa, ON', location: { latitude: 45.4255, longitude: -75.6925 } });
    if (url.includes('geocode/json')) return j({ status: 'OK', results: [{ formatted_address: '111 Wellington St, Ottawa, ON K1A 0A9, Canada' }] });
    if (url.includes('computeRoutes')) return j({ routes: [{ distanceMeters: 4200, duration: '540s', polyline: { encodedPolyline: '_p~iF~ps|U_ulLnnqC' } }] });
    if (url.includes('staticmap')) return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), { status: 200, headers: { 'content-type': 'image/png', 'cache-control': 'public, max-age=600' } });
    return new Response('nope', { status: 404 });
  }) as typeof fetch;
  return { f, calls };
}

describe('maps through the API', () => {
  const vendor = fakeGoogle();
  const KEY = 'server-key-never-in-the-app';
  const app = Fastify();
  registerGeo(app, { provider: googleProvider(KEY, vendor.f), fetchImpl: vendor.f, perMinute: 20 });
  // The app's provider, talking to the API through inject instead of the network.
  const appFetch = (async (input: string | URL | Request) => {
    const u = new URL(String(input));
    const r = await app.inject({ method: 'GET', url: u.pathname + u.search });
    return new Response(new Uint8Array(r.rawPayload), { status: r.statusCode, headers: r.headers as Record<string, string> });
  }) as typeof fetch;
  const geo = apiProvider('http://api.test/', appFetch, 'Google');
  afterAll(() => app.close());

  it('searches and resolves with one billing session per rider, key only on the server', async () => {
    const s = await geo.search('rideau', { near: { lat: 45.42, lng: -75.69 }, locale: 'en' });
    expect(s).toEqual([{ id: 'abc', label: 'Rideau Centre', secondary: 'Ottawa, ON' }]);
    const place = await geo.resolve(s[0]!, { locale: 'en' });
    expect(place).toMatchObject({ label: 'Rideau Centre', lat: 45.4255, lng: -75.6925 });

    const auto = vendor.calls.find((c) => c.url.includes('autocomplete'))!;
    const details = vendor.calls.find((c) => c.url.includes('/v1/places/abc'))!;
    const token = (auto.body as { sessionToken: string }).sessionToken;
    expect(new URL(details.url).searchParams.get('sessionToken')).toBe(token);
    expect(auto.headers['X-Goog-Api-Key']).toBe(KEY);
    // The next search starts a new session.
    await geo.search('lansdowne');
    const second = vendor.calls.filter((c) => c.url.includes('autocomplete'))[1]!;
    expect((second.body as { sessionToken: string }).sessionToken).not.toBe(token);
  });

  it('reverse-geocodes, routes and serves map images without exposing the key', async () => {
    expect(await geo.reverse({ lat: 45.4236, lng: -75.7009 })).toMatchObject({ label: '111 Wellington St', lat: 45.4236 });
    const r = await geo.route({ lat: 45.42, lng: -75.69 }, { lat: 45.44, lng: -75.73 });
    expect(r).toMatchObject({ distance_m: 4200, duration_s: 540 });
    expect(r.path.length).toBeGreaterThan(1);

    const url = geo.mapImageUrl({ center: { lat: 45.42, lng: -75.69 }, zoom: 13, width: 400, height: 300 })!;
    expect(url).toMatch(/^http:\/\/api\.test\/v1\/geo\/map\?/);
    expect(url).not.toContain(KEY);
    const img = await app.inject({ url: new URL(url).pathname + new URL(url).search });
    expect(img.statusCode).toBe(200);
    expect(img.headers['content-type']).toBe('image/png');
    expect(img.headers['cache-control']).toBe('public, max-age=600');
    expect(img.rawPayload.subarray(0, 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  });

  it('serves all of Canada, refuses requests abroad and bad input', async () => {
    expect((await app.inject({ url: '/v1/geo/reverse?lat=43.65&lng=-79.38' })).statusCode).toBe(200); // Toronto
    expect((await app.inject({ url: '/v1/geo/route?from=45.42,-75.69&to=43.65,-79.38' })).statusCode).toBe(200);
    expect((await app.inject({ url: '/v1/geo/reverse?lat=40.71&lng=-74.01' })).statusCode).toBe(422); // New York
    expect((await app.inject({ url: '/v1/geo/route?from=45.42,-75.69&to=40.71,-74.01' })).statusCode).toBe(422);
    expect((await app.inject({ url: '/v1/geo/search?q=rideau&lat=48.85&lng=2.35' })).statusCode).toBe(200); // phone abroad
    expect((await app.inject({ url: '/v1/geo/map?lat=45.42&lng=-75.69&zoom=13&w=5000&h=300' })).statusCode).toBe(400);
    expect((await app.inject({ url: '/v1/geo/search?q=' })).statusCode).toBe(400);
  });

  it('rate-limits each client', async () => {
    const limited = Fastify();
    registerGeo(limited, { provider: googleProvider(KEY, vendor.f), fetchImpl: vendor.f, perMinute: 3 });
    const codes = [];
    for (let i = 0; i < 5; i++) codes.push((await limited.inject({ url: '/v1/geo/reverse?lat=45.42&lng=-75.69' })).statusCode);
    expect(codes).toEqual([200, 200, 200, 429, 429]);
    await limited.close();
  });

  it('reports a vendor outage as 502, not a crash', async () => {
    const down = Fastify();
    const broken = (async () => new Response('quota', { status: 429 })) as typeof fetch;
    registerGeo(down, { provider: googleProvider(KEY, broken), fetchImpl: broken });
    expect((await down.inject({ url: '/v1/geo/reverse?lat=45.42&lng=-75.69' })).json()).toEqual({ error: 'maps_unavailable' });
    expect((await down.inject({ url: '/v1/geo/map?lat=45.42&lng=-75.69&zoom=13&w=300&h=300' })).statusCode).toBe(502);
    await down.close();
  });
});
