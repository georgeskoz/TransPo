// Staff live map: drivers online with their last position, open trips. Needs DATABASE_URL.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, createPool, type RouteProvider } from '../src/app';

const url = process.env.DATABASE_URL;
const fixedRoute: RouteProvider = { async route() { return { distance_m: 5_000, duration_s: 600 }; } };

const U = { rider: '10000000-0000-0000-0000-0000000005d1', on: '10000000-0000-0000-0000-0000000005d2', off: '10000000-0000-0000-0000-0000000005d3', staff: '10000000-0000-0000-0000-0000000005d4' };
const D = { on: '20000000-0000-0000-0000-0000000005d2', off: '20000000-0000-0000-0000-0000000005d3' };
const TRIP = { open: '30000000-0000-4000-8000-0000000005d1', done: '30000000-0000-4000-8000-0000000005d2' };
const PHONE = { rider: '+18195550691', on: '+18195550692', off: '+18195550693' };
const STAFF_EMAIL = 'live-staff@transpo.test';

describe.skipIf(!url)('admin live map (PostGIS)', () => {
  const db = createPool(url);
  const app = buildApp({ db, routes: fixedRoute, push: null, auth: { secret: 'test-secret-test-secret-test-secret-1234', sender: { async send() {} }, exposeCodes: true } });
  let staff = '';

  async function cleanup() {
    await db.query(`DELETE FROM trips WHERE id = ANY($1)`, [Object.values(TRIP)]);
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
    await db.query(`INSERT INTO users (id, phone_e164, email, full_name) VALUES ($1, $5, NULL, 'Lea Liverider'), ($2, $6, NULL, 'Omar Online'), ($3, $7, NULL, 'Fred Offline'), ($4, NULL, $8, 'Sue Staff')`,
      [U.rider, U.on, U.off, U.staff, PHONE.rider, PHONE.on, PHONE.off, STAFF_EMAIL]);
    await db.query(`INSERT INTO staff_members (user_id) VALUES ($1)`, [U.staff]);
    await db.query(`INSERT INTO drivers (id, user_id, driver_class, status, taxi_approved, active_mode) VALUES ($1, $2, 'taxi_and_delivery', 'approved', true, 'taxi'), ($3, $4, 'taxi_and_delivery', 'approved', true, 'offline')`,
      [D.on, U.on, D.off, U.off]);
    const trip = (id: string, status: string, driver: string | null) => db.query(
      `INSERT INTO trips (id, service_type, customer_id, driver_id, jurisdiction_id, tariff_id, tax_profile_id, pickup_point, dropoff_point, pickup_address, status, total_cents, requested_at)
       VALUES ($1, 'taxi', $2, $3, $4, $5, $6, 'SRID=4326;POINT(-75.72 45.43)', 'SRID=4326;POINT(-75.70 45.44)', 'Place du Portage', $7, 1500, now() - interval '3 minutes')`,
      [id, U.rider, driver, j, tariff, tax, status]);
    await trip(TRIP.open, 'matched', D.on);
    await trip(TRIP.done, 'completed', D.on);
    await app.live.hub.store.upsert({
      driver_id: D.on, lat: 45.428, lng: -75.713, can_drive_taxi: true, can_deliver_parcel: true, active_mode: 'taxi',
      permits: ['CA-QC:taxi'], active_trip_type: 'taxi', load_units: 0, capacity_units: 4, waypoints: [], acceptance_rate: 1,
    });
    const { challenge_id, dev_code } = (await app.inject({ method: 'POST', url: '/v1/auth/otp/start', payload: { email: STAFF_EMAIL, role: 'admin' } })).json();
    staff = `Bearer ${(await app.inject({ method: 'POST', url: '/v1/auth/otp/verify', payload: { challenge_id, code: dev_code } })).json().access_token}`;
  });

  afterAll(async () => { await app.live.hub.store.remove(D.on); await cleanup(); await app.close(); await db.end(); });

  it('is for staff only', async () => {
    expect((await app.inject({ url: '/v1/admin/live' })).statusCode).toBe(401);
  });

  it('shows online drivers with their position and open trips with their points', async () => {
    const r = await app.inject({ url: '/v1/admin/live', headers: { authorization: staff } });
    expect(r.statusCode).toBe(200);
    const live = r.json();
    const on = live.drivers.find((d: any) => d.id === D.on);
    expect(on).toMatchObject({ full_name: 'Omar Online', mode: 'taxi', lat: 45.428, lng: -75.713, stale: false, busy: true });
    expect(live.drivers.some((d: any) => d.id === D.off)).toBe(false);
    const open = live.trips.find((t: any) => t.id === TRIP.open);
    expect(open).toMatchObject({ status: 'matched', driver_id: D.on, rider_name: 'Lea Liverider', pickup: { lat: 45.43, lng: -75.72 } });
    expect(live.trips.some((t: any) => t.id === TRIP.done)).toBe(false);
  });
});
