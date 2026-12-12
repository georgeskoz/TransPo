// Manual dispatch by staff: candidates, assign, re-dispatch, cancel, action log. Needs DATABASE_URL.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, createPool, type RouteProvider } from '../src/app';

const url = process.env.DATABASE_URL;
const fixedRoute: RouteProvider = { async route() { return { distance_m: 5_000, duration_s: 600 }; } };

const U = { rider: '10000000-0000-0000-0000-0000000006a1', a: '10000000-0000-0000-0000-0000000006a2', b: '10000000-0000-0000-0000-0000000006a3', c: '10000000-0000-0000-0000-0000000006a4', staff: '10000000-0000-0000-0000-0000000006a5' };
const D = { a: '20000000-0000-0000-0000-0000000006a2', b: '20000000-0000-0000-0000-0000000006a3', c: '20000000-0000-0000-0000-0000000006a4' };
const T = { parcel: '30000000-0000-4000-8000-0000000006a1', taxi: '30000000-0000-4000-8000-0000000006a2', done: '30000000-0000-4000-8000-0000000006a3', other: '30000000-0000-4000-8000-0000000006a4' };
const PHONE = { rider: '+18195550671', a: '+18195550672', b: '+18195550673', c: '+18195550674' };
const STAFF_EMAIL = 'dispatch-staff@transpo.test';

describe.skipIf(!url)('admin manual dispatch (PostGIS)', () => {
  const db = createPool(url);
  const app = buildApp({
    db, routes: fixedRoute, push: null, live: { rounds: 1, retryDelayMs: 0 },
    auth: { secret: 'test-secret-test-secret-test-secret-1234', sender: { async send() {} }, exposeCodes: true },
  });
  let staff = '';
  const as = (method: 'GET' | 'POST', path: string, payload?: object) => app.inject({ method, url: path, headers: { authorization: staff }, payload });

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
    await db.query(`INSERT INTO users (id, phone_e164, email, full_name) VALUES ($1, $6, NULL, 'Rose Rider'), ($2, $7, NULL, 'Ali Courier'), ($3, $8, NULL, 'Ben Offline'), ($4, $9, NULL, 'Cleo Taxi'), ($5, NULL, $10, 'Dina Dispatch')`,
      [U.rider, U.a, U.b, U.c, U.staff, PHONE.rider, PHONE.a, PHONE.b, PHONE.c, STAFF_EMAIL]);
    await db.query(`INSERT INTO staff_members (user_id) VALUES ($1)`, [U.staff]);
    await db.query(`INSERT INTO drivers (id, user_id, driver_class, vehicle_type, status, taxi_approved, active_mode) VALUES
      ($1, $2, 'delivery_only', 'car', 'approved', false, 'parcel'), ($3, $4, 'delivery_only', 'car', 'approved', false, 'offline'),
      ($5, $6, 'taxi_and_delivery', 'car', 'approved', true, 'taxi')`, [D.a, U.a, D.b, U.b, D.c, U.c]);
    const trip = (id: string, service: string, status: string, driver: string | null) => db.query(
      `INSERT INTO trips (id, service_type, customer_id, driver_id, jurisdiction_id, tariff_id, tax_profile_id, pickup_point, dropoff_point, pickup_address, status, total_cents, requested_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'SRID=4326;POINT(-75.72 45.43)', 'SRID=4326;POINT(-75.70 45.44)', 'Place du Portage', $8, 1500, now() - interval '3 minutes')`,
      [id, service, U.rider, driver, j, tariff, tax, status]);
    await trip(T.parcel, 'parcel', 'requested', null);
    await trip(T.taxi, 'taxi', 'requested', null);
    await trip(T.done, 'parcel', 'completed', D.a);
    await trip(T.other, 'parcel', 'requested', null);
    await app.live.hub.store.upsert({
      driver_id: D.a, lat: 45.428, lng: -75.713, can_drive_taxi: false, can_deliver_parcel: true, active_mode: 'parcel',
      permits: [], active_trip_type: 'none', load_units: 0, capacity_units: 6, waypoints: [], acceptance_rate: 1,
    });
    const { challenge_id, dev_code } = (await app.inject({ method: 'POST', url: '/v1/auth/otp/start', payload: { email: STAFF_EMAIL, role: 'admin' } })).json();
    staff = `Bearer ${(await app.inject({ method: 'POST', url: '/v1/auth/otp/verify', payload: { challenge_id, code: dev_code } })).json().access_token}`;
  });

  afterAll(async () => {
    await app.live.dispatcher.settle();
    await app.live.hub.store.remove(D.a);
    await cleanup(); await app.close(); await db.end();
  });

  it('is for staff only', async () => {
    expect((await app.inject({ method: 'POST', url: `/v1/admin/trips/${T.parcel}/assign`, payload: { driver_id: D.a } })).statusCode).toBe(401);
  });

  it('lists drivers online who could take the trip, nearest first, with why others cannot', async () => {
    const r = await as('GET', `/v1/admin/trips/${T.parcel}/candidates`);
    expect(r.statusCode).toBe(200);
    const mine = r.json().drivers.filter((d: { id: string }) => Object.values(D).includes(d.id));
    expect(mine.map((d: { id: string }) => d.id)).toEqual([D.a, D.c]); // offline Ben is not listed
    expect(mine[0]).toMatchObject({ full_name: 'Ali Courier', blocked: null, distance_m: expect.any(Number) });
    expect(mine[1]).toMatchObject({ blocked: 'driver_not_available' }); // taxi mode, parcel trip
  });

  it('assigns a trip to a chosen driver and logs it', async () => {
    expect((await as('POST', `/v1/admin/trips/${T.parcel}/assign`, { driver_id: D.b })).json().error).toBe('driver_not_available');
    const r = await as('POST', `/v1/admin/trips/${T.parcel}/assign`, { driver_id: D.a, reason: 'Client au téléphone' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ status: 'matched', driver_id: D.a });
    expect((await app.live.hub.activeTrips(D.a)).map((t) => t.trip_id)).toContain(T.parcel);
  });

  it('refuses a taxi to a driver without the pickup-side licence', async () => {
    const r = await as('POST', `/v1/admin/trips/${T.taxi}/assign`, { driver_id: D.c });
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toBe('driver_no_permit');
  });

  it('re-dispatches without the current driver', async () => {
    const r = await as('POST', `/v1/admin/trips/${T.parcel}/redispatch`, { reason: 'Chauffeur ne répond pas' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ status: 'requested', driver_id: null });
    expect((await app.live.hub.activeTrips(D.a)).map((t) => t.trip_id)).not.toContain(T.parcel);
    await app.live.dispatcher.settle();
    // Ali was the only courier nearby and is left out of the new search.
    expect((await db.query(`SELECT status, driver_id FROM trips WHERE id = $1`, [T.parcel])).rows[0]).toEqual({ status: 'unfulfilled', driver_id: null });
  });

  it('cancels for the rider with a reason, and shows the log in the trip', async () => {
    await as('POST', `/v1/admin/trips/${T.other}/assign`, { driver_id: D.a });
    expect((await as('POST', `/v1/admin/trips/${T.other}/cancel`, {})).json().error).toBe('reason_required');
    const r = await as('POST', `/v1/admin/trips/${T.other}/cancel`, { reason: 'Le client a appelé pour annuler' });
    expect(r.json()).toMatchObject({ status: 'cancelled' });
    expect((await app.live.hub.activeTrips(D.a)).map((t) => t.trip_id)).not.toContain(T.other);
    const detail = (await as('GET', `/v1/admin/trips/${T.other}`)).json();
    expect(detail.staff_actions).toEqual([
      expect.objectContaining({ action: 'assign', to_driver_name: 'Ali Courier', staff_name: 'Dina Dispatch' }),
      expect.objectContaining({ action: 'cancel', from_driver_name: 'Ali Courier', reason: 'Le client a appelé pour annuler' }),
    ]);
  });

  it('leaves trips alone once the rider is aboard or it has ended', async () => {
    const r = await as('POST', `/v1/admin/trips/${T.done}/redispatch`, {});
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toBe('trip_not_dispatchable');
  });
});
