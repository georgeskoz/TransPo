// Staff tools about people: driver profile, disable / enable an account, staff list. Needs DATABASE_URL.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, createPool, type RouteProvider } from '../src/app';

const url = process.env.DATABASE_URL;
const fixedRoute: RouteProvider = { async route() { return { distance_m: 5_000, duration_s: 600 }; } };

const U = {
  rider: '10000000-0000-0000-0000-0000000005c1',
  driver: '10000000-0000-0000-0000-0000000005c2',
  admin: '10000000-0000-0000-0000-0000000005c3',
  reviewer: '10000000-0000-0000-0000-0000000005c4',
};
const DRIVER = '20000000-0000-0000-0000-0000000005c2';
const TRIP = '30000000-0000-4000-8000-0000000005c1';
const PHONE = { rider: '+18195550591', driver: '+18195550592' };
const EMAIL = { admin: 'people-admin@transpo.test', reviewer: 'people-reviewer@transpo.test', added: 'people-new@transpo.test' };

describe.skipIf(!url)('admin people tools (PostGIS)', () => {
  const db = createPool(url);
  const app = buildApp({ db, routes: fixedRoute, push: null, auth: { secret: 'test-secret-test-secret-test-secret-1234', sender: { async send() {} }, exposeCodes: true } });
  const h: Record<'admin' | 'reviewer' | 'rider', Record<string, string>> = { admin: {}, reviewer: {}, rider: {} };

  async function signIn(who: { phone?: string; email?: string }, role: 'rider' | 'admin') {
    const { challenge_id, dev_code } = (await app.inject({ method: 'POST', url: '/v1/auth/otp/start', payload: { ...who, role } })).json();
    const res = await app.inject({ method: 'POST', url: '/v1/auth/otp/verify', payload: { challenge_id, code: dev_code } });
    return { authorization: `Bearer ${res.json().access_token}`, refresh: res.json().refresh_token as string };
  }
  const call = (method: 'GET' | 'POST' | 'DELETE', path: string, headers = h.admin, payload?: object) =>
    app.inject({ method, url: path, headers: { authorization: headers.authorization! }, payload });

  async function cleanup() {
    await db.query(`DELETE FROM driver_transfers WHERE driver_id = $1`, [DRIVER]);
    await db.query(`DELETE FROM payments WHERE trip_id = $1`, [TRIP]);
    await db.query(`DELETE FROM trips WHERE id = $1`, [TRIP]);
    await db.query(`DELETE FROM driver_permits WHERE driver_id = $1`, [DRIVER]);
    await db.query(`DELETE FROM drivers WHERE id = $1`, [DRIVER]);
    const added = (await db.query(`SELECT id FROM users WHERE lower(email) = $1`, [EMAIL.added])).rows.map((r) => r.id);
    const ids = [...Object.values(U), ...added];
    await db.query(`DELETE FROM staff_members WHERE user_id = ANY($1)`, [ids]);
    await db.query(`DELETE FROM auth_sessions WHERE user_id = ANY($1)`, [ids]);
    await db.query(`DELETE FROM users WHERE id = ANY($1)`, [ids]);
    await db.query(`DELETE FROM otp_challenges WHERE destination = ANY($1)`, [[...Object.values(PHONE), ...Object.values(EMAIL)]]);
  }

  beforeAll(async () => {
    await cleanup();
    const j = (await db.query(`SELECT id FROM jurisdictions WHERE code = 'CA-QC'`)).rows[0].id;
    const tariff = (await db.query(`SELECT id FROM tariff_profiles LIMIT 1`)).rows[0].id;
    const tax = (await db.query(`SELECT id FROM tax_profiles LIMIT 1`)).rows[0].id;
    await db.query(
      `INSERT INTO users (id, phone_e164, email, full_name) VALUES ($1, $5, NULL, 'Rose Peoplerider'), ($2, $6, NULL, 'Dina Peopledriver'),
              ($3, NULL, $7, 'Ada Admin'), ($4, NULL, $8, 'Rémi Reviewer')`,
      [U.rider, U.driver, U.admin, U.reviewer, PHONE.rider, PHONE.driver, EMAIL.admin, EMAIL.reviewer]);
    await db.query(`INSERT INTO staff_members (user_id, staff_role) VALUES ($1, 'admin'), ($2, 'reviewer')`, [U.admin, U.reviewer]);
    await db.query(`INSERT INTO drivers (id, user_id, driver_class, status, active_mode) VALUES ($1, $2, 'taxi_and_delivery', 'approved', 'parcel')`, [DRIVER, U.driver]);
    await db.query(`INSERT INTO driver_permits (driver_id, jurisdiction_id, permit_type, verified_status, expires_at) VALUES ($1, $2, 'saaq_class_4c', 'verified', '2027-06-30'), ($1, $2, 'insurance', 'pending', NULL)`, [DRIVER, j]);
    await db.query(
      `INSERT INTO trips (id, service_type, customer_id, driver_id, jurisdiction_id, tariff_id, tax_profile_id, pickup_point, dropoff_point,
                          status, total_cents, charged_cents, platform_fee_cents, requested_at, completed_at)
       VALUES ($1, 'taxi', $2, $3, $4, $5, $6, 'SRID=4326;POINT(-75.72 45.43)', 'SRID=4326;POINT(-75.70 45.44)',
               'completed', 2000, 2300, 500, now() - interval '2 days', now() - interval '2 days' + interval '20 minutes')`,
      [TRIP, U.rider, DRIVER, j, tariff, tax]);
    h.admin = await signIn({ email: EMAIL.admin }, 'admin');
    h.reviewer = await signIn({ email: EMAIL.reviewer }, 'admin');
    h.rider = await signIn({ phone: PHONE.rider }, 'rider');
  });

  afterAll(async () => { await cleanup(); await app.close(); await db.end(); });

  it('is for staff only', async () => {
    expect((await call('GET', `/v1/admin/drivers/${DRIVER}`, h.rider)).statusCode).toBe(403);
    expect((await call('GET', '/v1/admin/staff', h.rider)).statusCode).toBe(403);
  });

  it('shows one driver with documents, trips and money', async () => {
    const r = await call('GET', `/v1/admin/drivers/${DRIVER}`);
    expect(r.statusCode).toBe(200);
    const p = r.json();
    expect(p.driver).toMatchObject({ id: DRIVER, user_id: U.driver, full_name: 'Dina Peopledriver', phone: PHONE.driver, status: 'approved' });
    expect(p.documents.map((d: any) => d.status).sort()).toEqual(['pending', 'verified']);
    expect(p.documents.find((d: any) => d.status === 'verified').expires_at).toBe('2027-06-30');
    expect(p.stats).toMatchObject({ completed: 1, completed_30d: 1, charged_30d_cents: 2300, fee_30d_cents: 500 });
    expect(p.payouts).toMatchObject({ paid_30d_cents: 0, held_cents: 0, failed: 0 });
    expect(p.vehicle).toBeNull();
    expect((await call('GET', '/v1/admin/drivers/20000000-0000-0000-0000-000000000000')).statusCode).toBe(404);
  });

  it('disables an account: sessions end, the driver goes offline, sign-in is refused; enabling undoes it', async () => {
    const driver = await signIn({ phone: PHONE.driver }, 'rider');
    expect((await call('POST', `/v1/admin/users/${U.driver}/disable`, h.reviewer, { reason: 'test' })).json().error).toBe('admin_only');
    expect((await call('POST', `/v1/admin/users/${U.driver}/disable`, h.admin, {})).statusCode).toBe(400); // reason required
    const r = await call('POST', `/v1/admin/users/${U.driver}/disable`, h.admin, { reason: 'Plainte de sécurité' });
    expect(r.statusCode).toBe(200);
    expect(r.json().disabled_at).toBeTruthy();
    expect((await db.query(`SELECT active_mode FROM drivers WHERE id = $1`, [DRIVER])).rows[0].active_mode).toBe('offline');
    expect((await app.inject({ method: 'POST', url: '/v1/auth/refresh', payload: { refresh_token: driver.refresh } })).statusCode).toBe(401);
    const start = (await app.inject({ method: 'POST', url: '/v1/auth/otp/start', payload: { phone: PHONE.driver, role: 'rider' } })).json();
    if (start.challenge_id) {
      const v = await app.inject({ method: 'POST', url: '/v1/auth/otp/verify', payload: { challenge_id: start.challenge_id, code: start.dev_code } });
      expect(v.json().error).toBe('account_disabled');
    }
    expect((await call('POST', `/v1/admin/users/${U.admin}/disable`, h.admin, { reason: 'myself' })).json().error).toBe('cannot_disable_self');

    const e = await call('POST', `/v1/admin/users/${U.driver}/enable`, h.admin, {});
    expect(e.json().disabled_at).toBeNull();
  });

  it('lists, adds, changes and removes staff; admins only, never yourself', async () => {
    const list = (await call('GET', '/v1/admin/staff', h.reviewer)).json();
    expect(list.map((s: any) => s.email)).toEqual(expect.arrayContaining([EMAIL.admin, EMAIL.reviewer]));
    expect((await call('POST', '/v1/admin/staff', h.reviewer, { email: EMAIL.added })).json().error).toBe('admin_only');

    const add = (await call('POST', '/v1/admin/staff', h.admin, { email: 'People-New@Transpo.test', staff_role: 'reviewer' })).json();
    expect(add).toMatchObject({ email: EMAIL.added, staff_role: 'reviewer' });
    // The new person can now get a portal code.
    expect((await app.inject({ method: 'POST', url: '/v1/auth/otp/start', payload: { email: EMAIL.added, role: 'admin' } })).statusCode).toBe(201);

    // Promoting the reviewer ends their portal session.
    await call('POST', '/v1/admin/staff', h.admin, { email: EMAIL.reviewer, staff_role: 'admin' });
    expect((await app.inject({ method: 'POST', url: '/v1/auth/refresh', payload: { refresh_token: h.reviewer.refresh } })).statusCode).toBe(401);

    expect((await call('POST', '/v1/admin/staff', h.admin, { email: EMAIL.admin, staff_role: 'reviewer' })).json().error).toBe('cannot_demote_self');
    expect((await call('DELETE', `/v1/admin/staff/${U.admin}`, h.admin)).json().error).toBe('cannot_remove_self');
    expect((await call('DELETE', `/v1/admin/staff/${add.user_id}`, h.admin)).json()).toEqual({ ok: true });
    expect((await call('DELETE', `/v1/admin/staff/${add.user_id}`, h.admin)).statusCode).toBe(404);
  });
});
