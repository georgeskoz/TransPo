// Staff support tools: trip search, trip detail, rider lookup, disputes. Needs DATABASE_URL.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, createPool, type RouteProvider } from '../src/app';
import { phoneQuery } from '../src/support';
import { staffLogin } from './staff-login';

const url = process.env.DATABASE_URL;
const fixedRoute: RouteProvider = { async route() { return { distance_m: 5_000, duration_s: 600 }; } };

const U = {
  rider: '10000000-0000-0000-0000-0000000003a1',
  driver: '10000000-0000-0000-0000-0000000003a2',
  staff: '10000000-0000-0000-0000-0000000003a3',
  sender: '10000000-0000-0000-0000-0000000003a4',
};
const DRIVER = '20000000-0000-0000-0000-0000000003a2';
const TRIP = {
  done: '30000000-0000-4000-8000-0000000003a1',
  disputed: '30000000-0000-4000-8000-0000000003a2',
  live: '30000000-0000-4000-8000-0000000003a3',
  parcel: '30000000-0000-4000-8000-0000000003a4',
};
const PHONE = { rider: '+18195550761', driver: '+18195550762' };
const STAFF_EMAIL = 'support-staff@transpo.test';

it('reads phone numbers the way staff type them', () => {
  expect(phoneQuery('613 555-0101')).toBe('+16135550101');
  expect(phoneQuery('+1 (819) 555-0761')).toBe('+18195550761');
  expect(phoneQuery('Rita')).toBeNull();
  expect(phoneQuery('3a1b2c3d')).toBeNull();
});

describe.skipIf(!url)('support tools (PostGIS)', () => {
  const db = createPool(url);
  const app = buildApp({ db, routes: fixedRoute, push: null, auth: { secret: 'test-secret-test-secret-test-secret-1234', sender: { async send() {} }, exposeCodes: true } });
  const h: Record<'staff' | 'rider', Record<string, string>> = { staff: {}, rider: {} };

  async function signIn(who: { phone?: string; email?: string }, role: 'rider' | 'admin') {
    if (role === 'admin') {
      const res = await staffLogin(app, db, who.email!);
      return { authorization: `Bearer ${res.json().access_token}` };
    }
    const { challenge_id, dev_code } = (await app.inject({ method: 'POST', url: '/v1/auth/otp/start', payload: { ...who, role } })).json();
    const res = await app.inject({ method: 'POST', url: '/v1/auth/otp/verify', payload: { challenge_id, code: dev_code } });
    return { authorization: `Bearer ${res.json().access_token}` };
  }
  const get = (path: string, headers = h.staff) => app.inject({ method: 'GET', url: path, headers });

  async function cleanup() {
    const trips = Object.values(TRIP);
    await db.query(`DELETE FROM payments WHERE trip_id = ANY($1)`, [trips]);
    await db.query(`DELETE FROM trips WHERE id = ANY($1)`, [trips]);
    await db.query(`DELETE FROM drivers WHERE id = $1`, [DRIVER]);
    await db.query(`DELETE FROM staff_members WHERE user_id = $1`, [U.staff]);
    await db.query(`DELETE FROM users WHERE id = ANY($1)`, [Object.values(U)]);
    await db.query(`DELETE FROM otp_challenges WHERE destination = ANY($1)`, [[...Object.values(PHONE), STAFF_EMAIL]]);
  }

  beforeAll(async () => {
    await cleanup();
    const j = (await db.query(`SELECT id FROM jurisdictions WHERE code = 'CA-ON-OTTAWA'`)).rows[0].id;
    const tariff = (await db.query(`SELECT id FROM tariff_profiles LIMIT 1`)).rows[0].id;
    const tax = (await db.query(`SELECT id FROM tax_profiles LIMIT 1`)).rows[0].id;
    await db.query(`INSERT INTO users (id, phone_e164, email, full_name) VALUES ($1, $4, NULL, 'Rita Supportrider'), ($2, $5, NULL, 'Dan Supportdriver'), ($3, NULL, $6, 'Sam Staff')`,
      [U.rider, U.driver, U.staff, PHONE.rider, PHONE.driver, STAFF_EMAIL]);
    await db.query(`INSERT INTO users (id, full_name) VALUES ($1, 'Paula Supportsender')`, [U.sender]);
    await db.query(`INSERT INTO staff_members (user_id) VALUES ($1)`, [U.staff]);
    await db.query(`INSERT INTO drivers (id, user_id, driver_class, status) VALUES ($1, $2, 'taxi_and_delivery', 'approved')`, [DRIVER, U.driver]);
    const trip = (id: string, status: string, ago: string, extra: { driver?: boolean; charged?: number; parcel?: boolean } = {}) => db.query(
      `INSERT INTO trips (id, service_type, customer_id, driver_id, jurisdiction_id, tariff_id, tax_profile_id, pickup_point, dropoff_point,
                          pickup_address, dropoff_address, status, total_cents, charged_cents, requested_at, completed_at)
       VALUES ($1, $10, $2, $3, $4, $5, $6, 'SRID=4326;POINT(-75.70 45.42)', 'SRID=4326;POINT(-75.69 45.43)',
               '111 Wellington St', '1015 Bank St', $7, 1800, $8, now() - $9::interval, CASE WHEN $7 = 'completed' THEN now() - $9::interval + interval '15 minutes' END)`,
      [id, extra.parcel ? U.sender : U.rider, extra.driver ? DRIVER : null, j, tariff, tax, status, extra.charged ?? null, ago, extra.parcel ? 'parcel' : 'taxi']);
    await trip(TRIP.done, 'completed', '3 days', { driver: true, charged: 1720 });
    await trip(TRIP.disputed, 'completed', '2 days', { driver: true, charged: 2100 });
    await trip(TRIP.live, 'matched', '5 minutes', { driver: true });
    await trip(TRIP.parcel, 'requested', '1 day', { parcel: true });
    await db.query(`INSERT INTO payments (trip_id, kind, status, authorized_cents, captured_cents, refunded_cents) VALUES ($1, 'fare', 'captured', 2500, 1720, 500)`, [TRIP.done]);
    await db.query(`INSERT INTO payments (trip_id, kind, status, authorized_cents, captured_cents, disputed) VALUES ($1, 'fare', 'captured', 2500, 2100, true)`, [TRIP.disputed]);
    h.staff = await signIn({ email: STAFF_EMAIL }, 'admin');
    h.rider = await signIn({ phone: PHONE.rider }, 'rider');
  });

  afterAll(async () => { await cleanup(); await app.close(); await db.end(); });

  it('is for staff only', async () => {
    expect((await app.inject({ url: '/v1/admin/trips' })).statusCode).toBe(401);
    expect((await get('/v1/admin/trips', h.rider)).statusCode).toBe(403);
    expect((await get('/v1/admin/riders?q=Rita', h.rider)).statusCode).toBe(403);
  });

  it('finds trips by rider phone as typed, by driver name, by id prefix and by full id', async () => {
    const byPhone = (await get(`/v1/admin/trips?q=${encodeURIComponent('819 555-0761')}`)).json().trips;
    expect(byPhone.map((t: any) => t.id)).toEqual([TRIP.live, TRIP.disputed, TRIP.done]); // newest first
    expect(byPhone[0]).toMatchObject({ rider_name: 'Rita Supportrider', driver_name: 'Dan Supportdriver', status: 'matched' });

    const byName = (await get('/v1/admin/trips?q=supportdriver')).json().trips;
    expect(byName).toHaveLength(3);
    expect((await get(`/v1/admin/trips?q=${TRIP.done.slice(0, 8)}&rider_id=${U.rider}`)).json().trips.map((t: any) => t.id)).toContain(TRIP.done);
    expect((await get(`/v1/admin/trips?q=${TRIP.done}`)).json().trips.map((t: any) => t.id)).toEqual([TRIP.done]);
    expect((await get('/v1/admin/trips?q=1015%20Bank')).json().trips.length).toBeGreaterThanOrEqual(3);
  });

  it('filters by status, disputes and refunds, and pages', async () => {
    const mine = `rider_id=${U.rider}`;
    expect((await get(`/v1/admin/trips?${mine}&status=active`)).json().trips.map((t: any) => t.id)).toEqual([TRIP.live]);
    const disputed = (await get(`/v1/admin/trips?${mine}&disputed=1`)).json().trips;
    expect(disputed.map((t: any) => t.id)).toEqual([TRIP.disputed]);
    expect(disputed[0]).toMatchObject({ disputed: true, charged_cents: 2100, payment_status: 'captured' });
    expect((await get(`/v1/admin/trips?${mine}&refunded=1`)).json().trips[0]).toMatchObject({ id: TRIP.done, refunded_cents: 500 });

    const page1 = (await get(`/v1/admin/trips?${mine}&limit=2`)).json();
    expect(page1.trips).toHaveLength(2);
    const page2 = (await get(`/v1/admin/trips?${mine}&limit=2&before=${encodeURIComponent(page1.next_before)}`)).json();
    expect(page2.trips.map((t: any) => t.id)).toEqual([TRIP.done]);
    expect(page2.next_before).toBeNull();

    expect((await get('/v1/admin/disputes')).json().map((t: any) => t.id)).toContain(TRIP.disputed);
  });

  it('shows one trip in full', async () => {
    const t = (await get(`/v1/admin/trips/${TRIP.done}`)).json();
    expect(t).toMatchObject({
      id: TRIP.done, status: 'completed', rider_phone: PHONE.rider, driver_phone: PHONE.driver,
      pickup_address: '111 Wellington St', pickup: { lat: 45.42, lng: -75.7 }, refunded_cents: 500, trail: { points: 0 },
    });
    expect((await get('/v1/admin/trips/30000000-0000-4000-8000-000000000999')).statusCode).toBe(404);
  });

  it('looks up a rider by phone, email or name, with their trip count', async () => {
    const [r] = (await get(`/v1/admin/riders?q=${encodeURIComponent('(819) 555-0761')}`)).json();
    expect(r).toMatchObject({ id: U.rider, full_name: 'Rita Supportrider', trips: 3, charged_cents: 3820, cancelled: 0, driver_id: null });
    expect((await get('/v1/admin/riders?q=supportrider')).json().map((x: any) => x.id)).toEqual([U.rider]);
    const [d] = (await get('/v1/admin/riders?q=Dan%20Support')).json();
    expect(d).toMatchObject({ id: U.driver, driver_id: DRIVER, trips: 0 });
    expect((await get(`/v1/admin/riders?q=${STAFF_EMAIL}`)).json()[0]).toMatchObject({ staff_role: 'admin' });
  });

  it('lists customers, taxi riders apart from delivery clients', async () => {
    const ids = async (qs: string) => (await get(`/v1/admin/riders${qs}`)).json().map((x: any) => x.id) as string[];
    const all = await ids('');
    expect(all).toEqual(expect.arrayContaining([U.rider, U.sender]));
    expect(all).not.toContain(U.driver); // drivers and staff with no trips are not customers
    expect(all).not.toContain(U.staff);
    const taxi = await ids('?service=taxi');
    expect(taxi).toContain(U.rider);
    expect(taxi).not.toContain(U.sender);
    const parcel = await ids('?service=parcel');
    expect(parcel).toContain(U.sender);
    expect(parcel).not.toContain(U.rider);
    expect(await ids('?service=parcel&q=supportrider')).toEqual([]);
    const [rita] = (await get('/v1/admin/riders?q=supportrider')).json();
    expect(rita).toMatchObject({ taxi_trips: 3, parcel_trips: 0 });
  });

  it('counts each driver\'s taxi rides and deliveries in the drivers list', async () => {
    const d = (await get('/v1/admin/drivers')).json().find((x: any) => x.id === DRIVER);
    expect(d).toMatchObject({ taxi_trips: 2, parcel_trips: 0 });
  });
});
