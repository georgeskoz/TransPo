// Late driver, no-show wait, on-site cancels (too many passengers, items don't fit) and vehicle seats.
// Needs DATABASE_URL. Test ids end in a7*, phones +1613555077x.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, createPool, type RouteProvider } from '../src/app';
import { staffLogin } from './staff-login';

const url = process.env.DATABASE_URL;
const fixedRoute: RouteProvider = { async route() { return { distance_m: 5_000, duration_s: 600 }; } };

const U = { rider: '10000000-0000-0000-0000-0000000000a1', a: '10000000-0000-0000-0000-0000000000a2', van: '10000000-0000-0000-0000-0000000000a3', staff: '10000000-0000-0000-0000-0000000000a4' };
const D = { a: '20000000-0000-0000-0000-0000000000a2', van: '20000000-0000-0000-0000-0000000000a3' };
const T = {
  late: '30000000-0000-4000-8000-0000000000a1', chained: '30000000-0000-4000-8000-0000000000a2', onSite: '30000000-0000-4000-8000-0000000000a3',
  luggage: '30000000-0000-4000-8000-0000000000a4', party: '30000000-0000-4000-8000-0000000000a5', clock: '30000000-0000-4000-8000-0000000000a6',
};
const PHONE = { rider: '+16135550771', a: '+16135550772', van: '+16135550773' };
const STAFF_EMAIL = 'pickup-rules-staff@transpo.test';

describe.skipIf(!url)('pickup rules (PostGIS)', () => {
  const db = createPool(url);
  const app = buildApp({
    db, routes: fixedRoute, push: null, live: { rounds: 1, retryDelayMs: 0 },
    auth: { secret: 'test-secret-test-secret-test-secret-1234', sender: { async send() {} }, exposeCodes: true },
  });
  const tokens: Record<string, string> = {};
  const post = (who: string, path: string, payload: object = {}) => app.inject({ method: 'POST', url: path, headers: { authorization: tokens[who]! }, payload });
  const get = (who: string, path: string) => app.inject({ method: 'GET', url: path, headers: { authorization: tokens[who]! } });
  const row = async (id: string) => (await db.query(`SELECT status, driver_id, delay_level, arrived_at FROM trips WHERE id = $1`, [id])).rows[0];
  const lastCancel = async (id: string) => (await db.query(
    `SELECT cancelled_by, driver_id, reason, note, outcome FROM trip_cancellations WHERE trip_id = $1 ORDER BY created_at DESC LIMIT 1`, [id])).rows[0];

  async function signIn(key: 'rider' | 'a' | 'van', role: 'rider' | 'driver') {
    const start = await app.inject({ method: 'POST', url: '/v1/auth/otp/start', payload: { phone: PHONE[key], role } });
    const { challenge_id, dev_code } = start.json();
    tokens[key] = `Bearer ${(await app.inject({ method: 'POST', url: '/v1/auth/otp/verify', payload: { challenge_id, code: dev_code } })).json().access_token}`;
  }

  async function cleanup() {
    await db.query(`DELETE FROM trips WHERE id = ANY($1)`, [Object.values(T)]);
    await db.query(`DELETE FROM drivers WHERE id = ANY($1)`, [Object.values(D)]);
    await db.query(`DELETE FROM staff_members WHERE user_id = $1`, [U.staff]);
    await db.query(`DELETE FROM auth_sessions WHERE user_id = ANY($1)`, [Object.values(U)]);
    await db.query(`DELETE FROM users WHERE id = ANY($1)`, [Object.values(U)]);
    await db.query(`DELETE FROM otp_challenges WHERE destination = ANY($1)`, [[...Object.values(PHONE), STAFF_EMAIL]]);
  }

  beforeAll(async () => {
    await cleanup();
    const j = (await db.query(`SELECT id FROM jurisdictions WHERE code = 'CA-QC'`)).rows[0].id;
    const tariff = (await db.query(`SELECT id FROM tariff_profiles LIMIT 1`)).rows[0].id;
    const tax = (await db.query(`SELECT id FROM tax_profiles LIMIT 1`)).rows[0].id;
    await db.query(`INSERT INTO users (id, phone_e164, email, full_name) VALUES ($1, $5, NULL, 'Rita Rider'), ($2, $6, NULL, 'Alain Taxi'), ($3, $7, NULL, 'Vincent Van'), ($4, NULL, $8, 'Sam Support')`,
      [U.rider, U.a, U.van, U.staff, PHONE.rider, PHONE.a, PHONE.van, STAFF_EMAIL]);
    await db.query(`INSERT INTO staff_members (user_id) VALUES ($1)`, [U.staff]);
    await db.query(`INSERT INTO drivers (id, user_id, driver_class, vehicle_type, status, taxi_approved, active_mode) VALUES
      ($1, $2, 'taxi_and_delivery', 'car', 'approved', true, 'taxi'), ($3, $4, 'taxi_and_delivery', 'suv_van', 'approved', true, 'taxi')`, [D.a, U.a, D.van, U.van]);
    const trip = (id: string, status: string, driver: string | null) => db.query(
      `INSERT INTO trips (id, service_type, customer_id, driver_id, jurisdiction_id, tariff_id, tax_profile_id, pickup_point, dropoff_point, pickup_address, status, total_cents, requested_at)
       VALUES ($1, 'taxi', $2, $3, $4, $5, $6, 'SRID=4326;POINT(-75.72 45.43)', 'SRID=4326;POINT(-75.70 45.44)', 'Place du Portage', $7, 1500, now() - interval '20 minutes')`,
      [id, U.rider, driver, j, tariff, tax, status]);
    await trip(T.late, 'matched', D.a);
    await trip(T.chained, 'matched', D.a);
    await trip(T.onSite, 'matched', D.a);
    await trip(T.luggage, 'arrived', D.a);
    await trip(T.party, 'requested', null);
    await trip(T.clock, 'matched', D.a);
    await db.query(`UPDATE trips SET passengers = 6 WHERE id = $1`, [T.party]);
    // Accepted 13 min ago (late); the chained one hasn't started its drive yet.
    await db.query(`UPDATE trips SET matched_at = now() - interval '13 minutes', transit_started_at = now() - interval '13 minutes' WHERE id = $1`, [T.late]);
    await db.query(`UPDATE trips SET matched_at = now() - interval '30 minutes', transit_started_at = NULL WHERE id = $1`, [T.chained]);
    await db.query(`UPDATE trips SET arrived_at = now() WHERE id = $1`, [T.luggage]);
    await signIn('rider', 'rider');
    await signIn('a', 'driver');
    await signIn('van', 'driver');
    tokens.staff = `Bearer ${(await staffLogin(app, db, STAFF_EMAIL)).json().access_token}`;
  });

  afterAll(async () => {
    await app.live.dispatcher.settle();
    await cleanup(); await app.close(); await db.end();
  });

  it('flags a late driver at 12 then 15 minutes, once per level, and lets the rider take another driver', async () => {
    const now = new Date();
    const first = await app.live.checkDelays(now);
    expect(first.filter((x) => Object.values(T).includes(x.id))).toEqual([{ id: T.late, level: 1 }]); // chained trip: clock not started
    expect((await app.live.checkDelays(now)).find((x) => x.id === T.late)).toBeUndefined(); // once per level
    const seen = (await get('rider', `/v1/trips/${T.late}`)).json();
    expect(seen.delay).toMatchObject({ level: 1 });
    expect((await app.live.checkDelays(new Date(now.getTime() + 3 * 60_000))).find((x) => x.id === T.late)).toEqual({ id: T.late, level: 2 });

    // Not late: no switching drivers. Late: the trip goes back to dispatch without that driver.
    expect((await post('rider', `/v1/trips/${T.clock}/new-driver`)).json().error).toBe('driver_not_late');
    const r = await post('rider', `/v1/trips/${T.late}/new-driver`);
    expect(r.statusCode).toBe(200);
    expect((await row(T.late)).driver_id).toBeNull();
    expect(await lastCancel(T.late)).toEqual({ cancelled_by: 'rider', driver_id: D.a, reason: 'driver_late', note: null, outcome: 'redispatched' });
    // Staff still see the trip was flagged late.
    expect((await db.query(`SELECT delay_flagged_at IS NOT NULL AS flagged FROM trips WHERE id = $1`, [T.late])).rows[0].flagged).toBe(true);
  });

  it('starts the no-show clock at "Arrived" and shows it to both sides', async () => {
    expect((await post('a', `/v1/trips/${T.clock}/status`, { status: 'arrived' })).statusCode).toBe(200);
    const t = (await get('rider', `/v1/trips/${T.clock}`)).json();
    expect(new Date(t.no_show_at).getTime() - new Date(t.arrived_at).getTime()).toBe(5 * 60_000);
    const early = await post('a', `/v1/trips/${T.clock}/driver-cancel`, { reason: 'rider_no_show' });
    expect(early.json()).toMatchObject({ error: 'no_show_too_early', no_show_at: t.no_show_at });
  });

  it('allows too many passengers / items don’t fit only on site, at once, and logs the reason', async () => {
    expect((await post('a', `/v1/trips/${T.onSite}/driver-cancel`, { reason: 'too_many_passengers' })).json().error).toBe('only_on_site');
    expect((await post('a', `/v1/trips/${T.onSite}/status`, { status: 'arrived' })).statusCode).toBe(200);
    const r = await post('a', `/v1/trips/${T.onSite}/driver-cancel`, { reason: 'too_many_passengers', note: '6 personnes' });
    expect(r.json()).toMatchObject({ outcome: 'cancelled', status: 'cancelled' });
    expect(await lastCancel(T.onSite)).toMatchObject({ cancelled_by: 'driver', reason: 'too_many_passengers', note: '6 personnes', outcome: 'cancelled' });
    expect((await get('rider', `/v1/trips/${T.onSite}`)).json()).toMatchObject({ status: 'cancelled', cancelled_by: 'driver', cancel_reason: 'too_many_passengers' });

    const l = await post('a', `/v1/trips/${T.luggage}/driver-cancel`, { reason: 'items_dont_fit', note: 'Trois grosses valises' });
    expect(l.statusCode).toBe(200);
    expect(await lastCancel(T.luggage)).toMatchObject({ reason: 'items_dont_fit', outcome: 'cancelled' });
    // Shown to staff like the other reasons.
    const page = (await get('staff', `/v1/admin/drivers/${D.a}`)).json();
    expect(page.cancellations.by_driver_30d).toMatchObject({ too_many_passengers: 1, items_dont_fit: 1 });
  });

  it('lets van drivers tag their seats and keeps larger parties for them', async () => {
    expect((await post('van', '/v1/drivers/me/seats', { passenger_seats: 12 })).statusCode).toBe(400);
    expect((await post('van', '/v1/drivers/me/seats', { passenger_seats: 7 })).json()).toEqual({ passenger_seats: 7 });
    expect((await get('van', '/v1/drivers/me')).json().passenger_seats).toBe(7);
    // Staff assigning by hand get the same seat check as dispatch.
    const cands = (await get('staff', `/v1/admin/trips/${T.party}/candidates`)).json();
    const by = (id: string) => cands.drivers.find((d: { id: string }) => d.id === id);
    expect(by(D.a)?.blocked).toBe('driver_too_few_seats');
    expect(by(D.van)?.blocked).not.toBe('driver_too_few_seats');
  });
});
