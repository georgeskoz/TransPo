// Stops on a taxi ride: the estimate routes through every stop, the market limit (pickup_rules.max_stops),
// stops stored on the trip and sent to the driver and staff. Needs DATABASE_URL for the API part.
// Also: the rider changes the destination during the ride. Test ids end in c7*, phones +1613555079x.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { maxStops } from '@transpo/dispatch';
import { buildApp, createPool, type RouteProvider } from '../src/app';
import { routeThrough } from '../src/routing';
import { staffLogin } from './staff-login';

/** Every leg is 1 km / 2 min, so the total tells how many legs were routed. */
const legs: RouteProvider = { async route() { return { distance_m: 1000, duration_s: 120 }; } };

describe('stops helpers', () => {
  it('routes leg by leg through the stops and adds them up', async () => {
    const p = { lat: 45.43, lng: -75.71 };
    expect(await routeThrough(legs, [p, p])).toEqual({ distance_m: 1000, duration_s: 120 });
    expect(await routeThrough(legs, [p, p, p, p])).toEqual({ distance_m: 3000, duration_s: 360 });
  });
  it('reads the market limit, 3 by default, 0 to 5', () => {
    expect(maxStops(null)).toBe(3);
    expect(maxStops({ max_stops: 0 })).toBe(0);
    expect(maxStops({ max_stops: 5 })).toBe(5);
    expect(maxStops({ max_stops: 9 })).toBe(3);
  });
});

const url = process.env.DATABASE_URL;
const U = { rider: '10000000-0000-0000-0000-0000000000c7', staff: '10000000-0000-0000-0000-0000000000c8' };
const PHONE = { rider: '+16135550791' };
const STAFF_EMAIL = 'stops-staff@transpo.test';
const HULL = { lat: 45.4285, lng: -75.7135 };
const GATINEAU_NORTH = { lat: 45.4765, lng: -75.7013 };
const STOP1 = { lat: 45.44, lng: -75.72, address: '25 rue Laurier' };
const STOP2 = { lat: 45.45, lng: -75.71, address: '100 boul. Maloney' };

describe.skipIf(!url)('taxi stops (PostGIS)', () => {
  const db = createPool(url);
  const app = buildApp({
    db, routes: legs, push: null, live: { rounds: 1, retryDelayMs: 0, config: { offer_timeout_sec: 1 } },
    auth: { secret: 'test-secret-test-secret-test-secret-1234', sender: { async send() {} }, exposeCodes: true },
  });
  const tokens: Record<string, string> = {};
  const req = (method: 'GET' | 'POST' | 'PATCH', who: string, path: string, payload?: object) =>
    app.inject({ method, url: path, headers: { authorization: tokens[who]! }, ...(payload ? { payload } : {}) });
  const trip = { service_type: 'taxi', operator_type: 'taxi', pickup: HULL, dropoff: GATINEAU_NORTH };

  async function cleanup() {
    await db.query(`DELETE FROM trips WHERE customer_id = $1`, [U.rider]);
    await db.query(`DELETE FROM staff_members WHERE user_id = $1`, [U.staff]);
    await db.query(`DELETE FROM auth_sessions WHERE user_id = ANY($1)`, [Object.values(U)]);
    await db.query(`DELETE FROM users WHERE id = ANY($1)`, [Object.values(U)]);
    await db.query(`DELETE FROM otp_challenges WHERE destination = ANY($1)`, [[PHONE.rider, STAFF_EMAIL]]);
  }

  beforeAll(async () => {
    await cleanup();
    await db.query(`INSERT INTO users (id, phone_e164, email, full_name) VALUES ($1, $3, NULL, 'Stéphanie Stops'), ($2, NULL, $4, 'Sam Support')`,
      [U.rider, U.staff, PHONE.rider, STAFF_EMAIL]);
    await db.query(`INSERT INTO staff_members (user_id) VALUES ($1)`, [U.staff]);
    const start = await app.inject({ method: 'POST', url: '/v1/auth/otp/start', payload: { phone: PHONE.rider, role: 'rider' } });
    const { challenge_id, dev_code } = start.json();
    tokens.rider = `Bearer ${(await app.inject({ method: 'POST', url: '/v1/auth/otp/verify', payload: { challenge_id, code: dev_code } })).json().access_token}`;
    tokens.staff = `Bearer ${(await staffLogin(app, db, STAFF_EMAIL)).json().access_token}`;
  });

  afterAll(async () => {
    await app.live.dispatcher.settle();
    await cleanup(); await app.close(); await db.end();
  });

  it('prices the route through every stop and tells the app the limit', async () => {
    const plain = (await req('POST', 'rider', '/v1/quotes', trip)).json();
    const two = (await req('POST', 'rider', '/v1/quotes', { ...trip, stops: [STOP1, STOP2] })).json();
    expect(plain.route.distance_m).toBe(1000);
    expect(two.route.distance_m).toBe(3000);
    expect(two.estimate.total_cents).toBeGreaterThan(plain.estimate.total_cents);
    const brand = (await app.inject({ method: 'GET', url: `/v1/brand?lat=${HULL.lat}&lng=${HULL.lng}` })).json();
    expect(brand.max_stops).toBe(3);
  });

  it('refuses more stops than the market allows, and stops on deliveries', async () => {
    const four = await req('POST', 'rider', '/v1/quotes', { ...trip, stops: [STOP1, STOP2, STOP1, STOP2] });
    expect(four.statusCode).toBe(400);
    expect(four.json()).toMatchObject({ error: 'too_many_stops', max_stops: 3 });
    const parcel = await req('POST', 'rider', '/v1/quotes', { ...trip, service_type: 'parcel', parcel: { size: 'small', weight_kg: 1 }, stops: [STOP1] });
    expect(parcel.json().error).toBe('stops_taxi_only');
  });

  it('stores the stops on the trip and shows them to staff', async () => {
    const r = await req('POST', 'rider', '/v1/trips', { ...trip, stops: [STOP1, STOP2], pickup_address: 'Hull', dropoff_address: 'Gatineau nord' });
    expect(r.statusCode).toBe(201);
    const t = r.json();
    expect(t.stops).toEqual([{ ...STOP1 }, { ...STOP2 }]);
    const detail = (await req('GET', 'staff', `/v1/admin/trips/${t.id}`)).json();
    expect(detail.stops.map((x: { address: string }) => x.address)).toEqual([STOP1.address, STOP2.address]);
  });

  it('lets the rider change the destination on the way, with a new estimate, logged for staff', async () => {
    const t = (await req('POST', 'rider', '/v1/trips', { ...trip, stops: [STOP1], dropoff_address: 'Gatineau nord' })).json();
    await db.query(`UPDATE trips SET status = 'in_progress' WHERE id = $1`, [t.id]);
    const NEW = { lat: 45.46, lng: -75.73 };
    const r = await req('PATCH', 'rider', `/v1/trips/${t.id}/destination`, { dropoff: NEW, dropoff_address: '50 rue Principale' });
    expect(r.statusCode).toBe(200);
    expect(r.json().trip).toMatchObject({ dropoff: NEW, dropoff_address: '50 rue Principale', stops: [{ address: STOP1.address }] });
    expect(r.json().estimate.total_cents).toBeGreaterThan(0);
    const detail = (await req('GET', 'staff', `/v1/admin/trips/${t.id}`)).json();
    expect(detail.destination_changes).toEqual([expect.objectContaining({ from_address: 'Gatineau nord', to_address: '50 rue Principale', estimate_cents: r.json().estimate.total_cents })]);
    // Not after the ride, and not someone else's trip.
    await db.query(`UPDATE trips SET status = 'completed' WHERE id = $1`, [t.id]);
    expect((await req('PATCH', 'rider', `/v1/trips/${t.id}/destination`, { dropoff: NEW })).statusCode).toBe(409);
    expect((await req('PATCH', 'staff', `/v1/trips/${t.id}/destination`, { dropoff: NEW })).statusCode).toBe(403);
  });

  it('adds a stop on the way without touching the destination, up to the limit, logged as a stop', async () => {
    const t = (await req('POST', 'rider', '/v1/trips', { ...trip, stops: [STOP1], dropoff_address: 'Gatineau nord' })).json();
    await db.query(`UPDATE trips SET status = 'in_progress' WHERE id = $1`, [t.id]);
    const add = (who: string, stop: object) => req('POST', who, `/v1/trips/${t.id}/stops`, { stop });
    const r = await add('rider', STOP2);
    expect(r.statusCode).toBe(200);
    const est = r.json().estimate.total_cents;
    expect(est).toBeGreaterThan(t.total_cents);
    expect(r.json().trip).toMatchObject({ dropoff: GATINEAU_NORTH, dropoff_address: 'Gatineau nord', stops: [STOP1, STOP2], total_cents: t.total_cents, estimate_cents: est });
    const detail = (await req('GET', 'staff', `/v1/admin/trips/${t.id}`)).json();
    expect(detail.destination_changes).toEqual([expect.objectContaining({ kind: 'stop_added', to_address: STOP2.address, estimate_cents: est })]);
    expect((await add('rider', { lat: 'x' })).json().error).toBe('stop_invalid');
    // Two at once with one place left: only one gets in.
    const two = await Promise.all([add('rider', STOP1), add('rider', STOP2)]);
    expect(two.filter((x) => x.statusCode === 200)).toHaveLength(1);
    expect((await add('rider', STOP1)).json()).toMatchObject({ error: 'too_many_stops', max_stops: 3 });
    expect((await add('staff', STOP1)).statusCode).toBe(403);
    await db.query(`UPDATE trips SET status = 'completed' WHERE id = $1`, [t.id]);
    expect((await add('rider', STOP1)).statusCode).toBe(409);
  });
});
