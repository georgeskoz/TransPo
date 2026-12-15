// Cancellation reasons: riders and drivers say why they cancel; staff see the reasons on the trip and
// the driver's page. Needs DATABASE_URL. Test ids end in 8c*, phones +1819555084x.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, createPool, type RouteProvider } from '../src/app';
import { staffLogin } from './staff-login';

const url = process.env.DATABASE_URL;
const fixedRoute: RouteProvider = { async route() { return { distance_m: 5_000, duration_s: 600 }; } };

const U = { rider: '10000000-0000-0000-0000-0000000008c1', a: '10000000-0000-0000-0000-0000000008c2', b: '10000000-0000-0000-0000-0000000008c3', staff: '10000000-0000-0000-0000-0000000008c4' };
const D = { a: '20000000-0000-0000-0000-0000000008c2', b: '20000000-0000-0000-0000-0000000008c3' };
const T = {
  riderLate: '30000000-0000-4000-8000-0000000008c1', riderOld: '30000000-0000-4000-8000-0000000008c2', noShow: '30000000-0000-4000-8000-0000000008c3',
  vehicle: '30000000-0000-4000-8000-0000000008c4', other: '30000000-0000-4000-8000-0000000008c5', aboard: '30000000-0000-4000-8000-0000000008c6',
};
const PHONE = { rider: '+18195550841', a: '+18195550842', b: '+18195550843' };
const STAFF_EMAIL = 'cancel-reasons-staff@transpo.test';

describe.skipIf(!url)('cancellation reasons (PostGIS)', () => {
  const db = createPool(url);
  const app = buildApp({
    db, routes: fixedRoute, push: null, live: { rounds: 1, retryDelayMs: 0 },
    auth: { secret: 'test-secret-test-secret-test-secret-1234', sender: { async send() {} }, exposeCodes: true },
  });
  const tokens: Record<string, string> = {};
  const post = (who: string, path: string, payload: object = {}) => app.inject({ method: 'POST', url: path, headers: { authorization: tokens[who]! }, payload });
  const get = (who: string, path: string) => app.inject({ method: 'GET', url: path, headers: { authorization: tokens[who]! } });
  const row = async (id: string) => (await db.query(`SELECT status, driver_id, cancelled_by FROM trips WHERE id = $1`, [id])).rows[0];

  async function signIn(key: 'rider' | 'a' | 'b', role: 'rider' | 'driver') {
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
    await db.query(`INSERT INTO users (id, phone_e164, email, full_name) VALUES ($1, $5, NULL, 'Rita Rider'), ($2, $6, NULL, 'Alain Taxi'), ($3, $7, NULL, 'Béa Taxi'), ($4, NULL, $8, 'Sam Support')`,
      [U.rider, U.a, U.b, U.staff, PHONE.rider, PHONE.a, PHONE.b, STAFF_EMAIL]);
    await db.query(`INSERT INTO staff_members (user_id) VALUES ($1)`, [U.staff]);
    await db.query(`INSERT INTO drivers (id, user_id, driver_class, vehicle_type, status, taxi_approved, active_mode) VALUES
      ($1, $2, 'taxi_and_delivery', 'car', 'approved', true, 'taxi'), ($3, $4, 'taxi_and_delivery', 'car', 'approved', true, 'taxi')`, [D.a, U.a, D.b, U.b]);
    const trip = (id: string, status: string, driver: string | null) => db.query(
      `INSERT INTO trips (id, service_type, customer_id, driver_id, jurisdiction_id, tariff_id, tax_profile_id, pickup_point, dropoff_point, pickup_address, status, total_cents, requested_at)
       VALUES ($1, 'taxi', $2, $3, $4, $5, $6, 'SRID=4326;POINT(-75.72 45.43)', 'SRID=4326;POINT(-75.70 45.44)', 'Place du Portage', $7, 1500, now() - interval '3 minutes')`,
      [id, U.rider, driver, j, tariff, tax, status]);
    await trip(T.riderLate, 'matched', D.a);
    await trip(T.riderOld, 'requested', null);
    await trip(T.noShow, 'matched', D.a);
    await trip(T.vehicle, 'matched', D.a);
    await trip(T.other, 'arrived', D.b);
    await trip(T.aboard, 'in_progress', D.b);
    await signIn('rider', 'rider');
    await signIn('a', 'driver');
    await signIn('b', 'driver');
    tokens.staff = `Bearer ${(await staffLogin(app, db, STAFF_EMAIL)).json().access_token}`;
  });

  afterAll(async () => {
    await app.live.dispatcher.settle();
    await cleanup(); await app.close(); await db.end();
  });

  it('checks the rider’s reason and keeps it with the cancel', async () => {
    expect((await post('rider', `/v1/trips/${T.riderLate}/cancel`, { reason: 'bored' })).json().error).toBe('cancel_reason_invalid');
    expect((await post('rider', `/v1/trips/${T.riderLate}/cancel`, { reason: 'other' })).json().error).toBe('cancel_note_required');
    const r = await post('rider', `/v1/trips/${T.riderLate}/cancel`, { reason: 'driver_late', note: 'Toujours à 15 min' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ status: 'cancelled', cancelled_by: 'rider' });
    const c = (await db.query(`SELECT cancelled_by, driver_id, trip_status, reason, note, outcome FROM trip_cancellations WHERE trip_id = $1`, [T.riderLate])).rows;
    expect(c).toEqual([{ cancelled_by: 'rider', driver_id: D.a, trip_status: 'matched', reason: 'driver_late', note: 'Toujours à 15 min', outcome: 'cancelled' }]);
  });

  it('still lets an older rider app cancel without a reason', async () => {
    expect((await post('rider', `/v1/trips/${T.riderOld}/cancel`, {})).statusCode).toBe(200);
    expect((await db.query(`SELECT reason FROM trip_cancellations WHERE trip_id = $1`, [T.riderOld])).rows[0].reason).toBe('not_given');
  });

  it('needs a driver reason, and a no-show only after arriving', async () => {
    expect((await post('a', `/v1/trips/${T.noShow}/driver-cancel`, {})).json().error).toBe('cancel_reason_required');
    expect((await post('a', `/v1/trips/${T.noShow}/driver-cancel`, { reason: 'rider_no_show' })).json().error).toBe('no_show_before_arrival');
    expect((await post('b', `/v1/trips/${T.noShow}/driver-cancel`, { reason: 'rider_asked' })).statusCode).toBe(404); // not their trip
    expect((await post('b', `/v1/trips/${T.aboard}/driver-cancel`, { reason: 'rider_asked' })).statusCode).toBe(409); // rider aboard
    expect((await post('rider', `/v1/trips/${T.noShow}/driver-cancel`, { reason: 'rider_asked' })).statusCode).toBe(403);
    expect((await post('a', `/v1/trips/${T.noShow}/status`, { status: 'arrived' })).statusCode).toBe(200);
    // The rider gets the no-show wait (5 min by default) before the driver can end the trip.
    const early = await post('a', `/v1/trips/${T.noShow}/driver-cancel`, { reason: 'rider_no_show' });
    expect(early.statusCode).toBe(409);
    expect(early.json().error).toBe('no_show_too_early');
    await db.query(`UPDATE trips SET arrived_at = now() - interval '6 minutes' WHERE id = $1`, [T.noShow]);
    const r = await post('a', `/v1/trips/${T.noShow}/driver-cancel`, { reason: 'rider_no_show' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ outcome: 'cancelled', status: 'cancelled' });
    expect(await row(T.noShow)).toEqual({ status: 'cancelled', driver_id: D.a, cancelled_by: 'driver' });
  });

  it('sends the trip to another driver when the driver cancels for their own reason', async () => {
    const r = await post('a', `/v1/trips/${T.vehicle}/driver-cancel`, { reason: 'vehicle_problem', note: 'Crevaison' });
    expect(r.json()).toMatchObject({ outcome: 'redispatched', status: 'cancelled' }); // over for this driver
    expect((await app.live.hub.activeTrips(D.a)).map((t) => t.trip_id)).not.toContain(T.vehicle);
    await app.live.dispatcher.settle();
    // Nobody else is online in this test: the new search ends without a driver, and never offers it to Alain again.
    expect(await row(T.vehicle)).toEqual({ status: 'unfulfilled', driver_id: null, cancelled_by: null });
    expect((await db.query(`SELECT count(*)::int AS n FROM driver_offers WHERE trip_id = $1 AND driver_id = $2`, [T.vehicle, D.a])).rows[0].n).toBe(0);
  });

  it('needs a note for "other"', async () => {
    expect((await post('b', `/v1/trips/${T.other}/driver-cancel`, { reason: 'other', note: ' ' })).json().error).toBe('cancel_note_required');
    expect((await post('b', `/v1/trips/${T.other}/driver-cancel`, { reason: 'other', note: 'Route fermée par la police' })).json().outcome).toBe('redispatched');
  });

  it('shows reasons on the trip and counts by reason on the driver page', async () => {
    const trip = (await get('staff', `/v1/admin/trips/${T.vehicle}`)).json();
    expect(trip.cancellations).toEqual([expect.objectContaining({ cancelled_by: 'driver', reason: 'vehicle_problem', note: 'Crevaison', outcome: 'redispatched', driver_name: 'Alain Taxi' })]);
    const list = (await get('staff', `/v1/admin/trips?rider_id=${U.rider}&status=cancelled`)).json().trips;
    expect(Object.fromEntries(list.map((t: { id: string; cancel_reason: string }) => [t.id, t.cancel_reason]))).toEqual({
      [T.riderLate]: 'driver_late', [T.riderOld]: 'not_given', [T.noShow]: 'rider_no_show',
    });
    const page = (await get('staff', `/v1/admin/drivers/${D.a}`)).json();
    expect(page.cancellations.by_driver_30d).toEqual({ rider_no_show: 1, vehicle_problem: 1 });
    expect(page.cancellations.by_rider_30d).toEqual({ driver_late: 1 });
    expect(page.cancellations.recent).toHaveLength(3);
    expect(page.stats.cancelled_by_driver_30d).toBe(2);
    // 2 cancelled with Alain on board the trip (rider late + no-show) + 1 dropped, out of 3 ended: all cancelled.
    expect(page.stats.cancellation_rate).toBe(1);
    expect(page.trips.find((t: { id: string }) => t.id === T.noShow)).toMatchObject({ cancelled_by: 'driver', cancel_reason: 'rider_no_show' });
  });
});
