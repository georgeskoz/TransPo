// Staff approve and suspend driver accounts (f-series ids and phones).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, createPool, type RouteProvider } from '../src/app';
import { staffLogin } from './staff-login';

const url = process.env.DATABASE_URL;
const fixedRoute: RouteProvider = { async route() { return { distance_m: 5_000, duration_s: 600 }; } };

describe.skipIf(!url)('driver account approval (PostGIS)', () => {
  const db = createPool(url);
  const app = buildApp({ db, routes: fixedRoute, payments: null, push: null, auth: { secret: 'test-secret-test-secret-test-secret-1234', sender: { async send() {} }, exposeCodes: true } });
  const user = { driver: 'f0000000-0000-0000-0000-0000000000a1', admin: 'f0000000-0000-0000-0000-0000000000a2' };
  const driverId = 'f1000000-0000-0000-0000-000000000001';
  const phone = '+18195550991', email = 'staff-f@transpo.test';
  let admin: Record<string, string>, driver: Record<string, string>;

  async function signIn(who: { phone?: string; email?: string }, role: 'driver' | 'admin') {
    if (role === 'admin') {
      const res = await staffLogin(app, db, who.email!);
      return { authorization: `Bearer ${res.json().access_token}` };
    }
    const { challenge_id, dev_code } = (await app.inject({ method: 'POST', url: '/v1/auth/otp/start', payload: { ...who, role } })).json();
    const res = await app.inject({ method: 'POST', url: '/v1/auth/otp/verify', payload: { challenge_id, code: dev_code } });
    return { authorization: `Bearer ${res.json().access_token}` };
  }

  beforeAll(async () => {
    await db.query(`DELETE FROM otp_challenges WHERE destination IN ($1, $2)`, [phone, email]);
    await db.query(`DELETE FROM drivers WHERE id = $1`, [driverId]);
    await db.query(`INSERT INTO users (id, phone_e164, email, full_name) VALUES ($1, $3, NULL, 'Fanny Courier'), ($2, NULL, $4, NULL)
      ON CONFLICT (id) DO UPDATE SET phone_e164 = EXCLUDED.phone_e164, email = EXCLUDED.email`, [user.driver, user.admin, phone, email]);
    await db.query(`INSERT INTO staff_members (user_id) VALUES ($1) ON CONFLICT DO NOTHING`, [user.admin]);
    await db.query(`INSERT INTO drivers (id, user_id, driver_class) VALUES ($1, $2, 'delivery_only')`, [driverId, user.driver]);
    admin = await signIn({ email }, 'admin');
    driver = await signIn({ phone }, 'driver');
  });
  afterAll(async () => {
    await db.query(`DELETE FROM drivers WHERE id = $1`, [driverId]);
    await db.query(`DELETE FROM staff_members WHERE user_id = $1`, [user.admin]);
    await app.close();
    await db.end();
  });

  const setStatus = (status: string, headers = admin) =>
    app.inject({ method: 'POST', url: `/v1/admin/drivers/${driverId}/status`, payload: { status }, headers });
  const goOnline = () => app.inject({ method: 'POST', url: '/v1/drivers/me/mode', payload: { mode: 'parcel' }, headers: driver });

  it('lists new drivers for staff only', async () => {
    expect((await app.inject({ url: '/v1/admin/drivers' })).statusCode).toBe(401);
    expect((await app.inject({ url: '/v1/admin/drivers', headers: driver })).statusCode).toBe(403);
    const rows = (await app.inject({ url: '/v1/admin/drivers?status=pending_review', headers: admin })).json();
    expect(rows.find((r: any) => r.id === driverId)).toMatchObject({ full_name: 'Fanny Courier', phone, status: 'pending_review', documents_verified: 0 });
  });

  it('lets only a super admin approve a test driver without documents, and logs it', async () => {
    const asTest = (headers: Record<string, string>) => app.inject({ method: 'POST', url: `/v1/admin/drivers/${driverId}/status`, payload: { status: 'approved', test_driver: true, reason: 'pilot test' }, headers });
    expect((await asTest(admin)).json()).toMatchObject({ error: 'super_admin_only' });
    await db.query(`UPDATE staff_members SET staff_role = 'super_admin' WHERE user_id = $1`, [user.admin]);
    try {
      const superAdmin = await signIn({ email }, 'admin'); // the role is in the token
      expect((await asTest(superAdmin)).json()).toMatchObject({ status: 'approved', test_driver: true, taxi_approved: false });
      const d = (await db.query(`SELECT registered_at, test_driver FROM drivers WHERE id = $1`, [driverId])).rows[0];
      expect(d).toMatchObject({ registered_at: null, test_driver: true });
      const ev = (await db.query(`SELECT detail, note FROM driver_events WHERE driver_id = $1 AND kind = 'status' ORDER BY created_at DESC LIMIT 1`, [driverId])).rows[0];
      expect(ev).toMatchObject({ detail: { to: 'approved', test_driver: true }, note: 'pilot test' });
      expect((await goOnline()).json()).toMatchObject({ active_mode: 'parcel' });
    } finally {
      await db.query(`UPDATE staff_members SET staff_role = 'admin' WHERE user_id = $1`, [user.admin]);
      await db.query(`UPDATE drivers SET status = 'pending_review', test_driver = false, active_mode = 'offline' WHERE id = $1`, [driverId]);
    }
  });

  it('refuses approval until every document is reviewed, then lets the driver go online', async () => {
    expect((await goOnline()).json().error).toBe('account_not_approved');
    expect((await setStatus('approved', driver)).statusCode).toBe(403);
    expect((await setStatus('approved')).json()).toMatchObject({ error: 'documents_not_reviewed', verified: 0 });

    const j = (await db.query(`SELECT id FROM jurisdictions WHERE code = 'CA-QC'`)).rows[0].id;
    await db.query(`INSERT INTO driver_permits (driver_id, jurisdiction_id, permit_type, verified_status) VALUES ($1, $2, 'licence', 'verified'), ($1, $2, 'insurance', 'pending')`, [driverId, j]);
    expect((await setStatus('approved')).json()).toMatchObject({ error: 'documents_not_reviewed', verified: 1, pending: 1 });

    await db.query(`UPDATE driver_permits SET verified_status = 'verified' WHERE driver_id = $1`, [driverId]);
    expect((await setStatus('approved')).json()).toMatchObject({ status: 'approved' });
    expect((await goOnline()).json()).toMatchObject({ active_mode: 'parcel' });
  });

  it('suspending takes the driver offline and keeps them off', async () => {
    expect((await setStatus('suspended')).json()).toMatchObject({ status: 'suspended', active_mode: 'offline' });
    expect((await goOnline()).json().error).toBe('account_not_approved');
  });
});
