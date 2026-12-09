// Operations checks for the uptime monitor and the portal (0b-series ids, staff email ops-0b@).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, createPool, type RouteProvider } from '../src/app';
import { JobBeats, opsOptionsFromEnv } from '../src/ops';

const url = process.env.DATABASE_URL;
const fixedRoute: RouteProvider = { async route() { return { distance_m: 5_000, duration_s: 600 }; } };

describe('JobBeats', () => {
  it('warns after one missed run and fails after three', () => {
    const b = new JobBeats();
    b.expect('purge', 60_000);
    const t = Date.now();
    expect(b.checks(t)[0]).toMatchObject({ name: 'job:purge', status: 'ok' });
    expect(b.checks(t + 100_000)[0]!.status).toBe('warn');
    expect(b.checks(t + 200_000)[0]!.status).toBe('fail');
    b.ok('purge');
    b.failed('purge', new Error('stripe down'));
    expect(b.checks(Date.now())[0]).toMatchObject({ status: 'warn', detail: 'last error: stripe down' });
  });
});

describe.skipIf(!url)('operations checks (PostGIS)', () => {
  const db = createPool(url);
  const TOKEN = 'ops-token-for-tests';
  const app = buildApp({
    db, routes: fixedRoute, payments: null, push: null,
    ops: { ...opsOptionsFromEnv({}), token: TOKEN },
    auth: { secret: 'test-secret-test-secret-test-secret-1234', sender: { async send() {} }, exposeCodes: true },
  });
  const USER = { rider: '0b000000-0000-0000-0000-000000000001', staff: '0b000000-0000-0000-0000-000000000002' };
  const TRIP = '0b100000-0000-0000-0000-000000000001';
  const email = 'ops-0b@transpo.test';
  let admin: Record<string, string>;

  beforeAll(async () => {
    await db.query(`DELETE FROM trips WHERE id = $1`, [TRIP]);
    await db.query(`DELETE FROM otp_challenges WHERE destination = $1`, [email]);
    await db.query(`INSERT INTO users (id, phone_e164, email) VALUES ($1, '+18195550801', NULL), ($2, NULL, $3)
      ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email`, [USER.rider, USER.staff, email]);
    await db.query(`INSERT INTO staff_members (user_id) VALUES ($1) ON CONFLICT DO NOTHING`, [USER.staff]);
    const { challenge_id, dev_code } = (await app.inject({ method: 'POST', url: '/v1/auth/otp/start', payload: { email, role: 'admin' } })).json();
    const res = await app.inject({ method: 'POST', url: '/v1/auth/otp/verify', payload: { challenge_id, code: dev_code } });
    admin = { authorization: `Bearer ${res.json().access_token}` };
  });
  afterAll(async () => {
    await db.query(`DELETE FROM trips WHERE id = $1`, [TRIP]);
    await db.query(`DELETE FROM staff_members WHERE user_id = $1`, [USER.staff]);
    await app.close();
    await db.end();
  });

  const ops = (headers: Record<string, string> = {}, q = '') => app.inject({ url: `/health/ops${q}`, headers });

  it('needs the ops token or a staff session', async () => {
    expect((await ops()).statusCode).toBe(401);
    expect((await ops({ 'x-ops-token': 'wrong' })).statusCode).toBe(401);
    const r = await ops({ 'x-ops-token': TOKEN });
    expect([200, 503]).toContain(r.statusCode);
    const names = r.json().checks.map((c: { name: string }) => c.name);
    expect(names).toEqual(expect.arrayContaining(['database', 'migrations', 'trips_stuck_in_dispatch', 'quebec_sales_pending', 'server_errors_15min']));
    expect(r.json().checks.find((c: { name: string }) => c.name === 'migrations')).toMatchObject({ status: 'ok', value: 0 });
    expect((await ops({}, `?token=${TOKEN}`)).statusCode).not.toBe(401);
    expect((await app.inject({ url: '/v1/admin/ops', headers: admin })).statusCode).toBe(200);
  });

  it('fails when a ride request sits unmatched, so the monitor alerts', async () => {
    const j = (await db.query(`SELECT id FROM jurisdictions WHERE code = 'CA-ON-OTTAWA'`)).rows[0].id;
    const tariff = (await db.query(`SELECT id FROM tariff_profiles LIMIT 1`)).rows[0].id;
    const tax = (await db.query(`SELECT id FROM tax_profiles LIMIT 1`)).rows[0].id;
    await db.query(
      `INSERT INTO trips (id, service_type, customer_id, jurisdiction_id, tariff_id, tax_profile_id, pickup_point, dropoff_point, status, requested_at)
       VALUES ($1, 'taxi', $2, $3, $4, $5, 'SRID=4326;POINT(-75.70 45.42)', 'SRID=4326;POINT(-75.69 45.43)', 'requested', now() - interval '40 minutes')`,
      [TRIP, USER.rider, j, tariff, tax]);
    const r = await ops({ 'x-ops-token': TOKEN });
    expect(r.statusCode).toBe(503);
    expect(r.json()).toMatchObject({ ok: false, status: 'fail' });
    const c = r.json().checks.find((x: { name: string }) => x.name === 'trips_stuck_in_dispatch');
    expect(c.status).toBe('fail');
    expect(c.value).toBeGreaterThanOrEqual(1);
    // The portal view reads the same report but never answers 503.
    expect((await app.inject({ url: '/v1/admin/ops', headers: admin })).statusCode).toBe(200);
  });
});
