// Staff payouts report: per driver earnings by status, failed transfers, CSV. Needs DATABASE_URL.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, createPool, type RouteProvider } from '../src/app';

const url = process.env.DATABASE_URL;
const fixedRoute: RouteProvider = { async route() { return { distance_m: 5_000, duration_s: 600 }; } };

const U = { rider: '10000000-0000-0000-0000-0000000005f1', a: '10000000-0000-0000-0000-0000000005f2', b: '10000000-0000-0000-0000-0000000005f3', staff: '10000000-0000-0000-0000-0000000005f4' };
const D = { a: '20000000-0000-0000-0000-0000000005f2', b: '20000000-0000-0000-0000-0000000005f3' };
const TRIP = ['30000000-0000-4000-8000-0000000005f1', '30000000-0000-4000-8000-0000000005f2', '30000000-0000-4000-8000-0000000005f3'];
const PHONE = { rider: '+18195550681', a: '+18195550682', b: '+18195550683' };
const STAFF_EMAIL = 'payouts-staff@transpo.test';

describe.skipIf(!url)('admin payouts report (PostGIS)', () => {
  const db = createPool(url);
  const app = buildApp({ db, routes: fixedRoute, push: null, auth: { secret: 'test-secret-test-secret-test-secret-1234', sender: { async send() {} }, exposeCodes: true } });
  let staff = '';

  async function cleanup() {
    await db.query(`DELETE FROM driver_transfers WHERE trip_id = ANY($1)`, [TRIP]);
    await db.query(`DELETE FROM payments WHERE trip_id = ANY($1)`, [TRIP]);
    await db.query(`DELETE FROM trips WHERE id = ANY($1)`, [TRIP]);
    await db.query(`DELETE FROM driver_payout_accounts WHERE driver_id = ANY($1)`, [Object.values(D)]);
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
    await db.query(`INSERT INTO users (id, phone_e164, email, full_name) VALUES ($1, $5, NULL, 'Rita Rider'), ($2, $6, NULL, 'Alain Avance'), ($3, $7, NULL, 'Bea Bloquee'), ($4, NULL, $8, 'Sam Staff')`,
      [U.rider, U.a, U.b, U.staff, PHONE.rider, PHONE.a, PHONE.b, STAFF_EMAIL]);
    await db.query(`INSERT INTO staff_members (user_id) VALUES ($1)`, [U.staff]);
    await db.query(`INSERT INTO drivers (id, user_id, driver_class, status, taxi_approved) VALUES ($1, $2, 'taxi_and_delivery', 'approved', true), ($3, $4, 'taxi_and_delivery', 'approved', true)`, [D.a, U.a, D.b, U.b]);
    await db.query(`INSERT INTO driver_payout_accounts (driver_id, stripe_account_id, details_submitted, payouts_enabled, transfers_active) VALUES ($1, 'acct_test_5f2', true, true, true), ($2, 'acct_test_5f3', false, false, false)`, [D.a, D.b]);
    const at = "'2026-12-08 15:00:00-05'";
    for (const [i, id] of TRIP.entries()) {
      await db.query(
        `INSERT INTO trips (id, service_type, customer_id, driver_id, jurisdiction_id, tariff_id, tax_profile_id, pickup_point, dropoff_point, status, total_cents, requested_at)
         VALUES ($1, 'taxi', $2, $3, $4, $5, $6, 'SRID=4326;POINT(-75.72 45.43)', 'SRID=4326;POINT(-75.70 45.44)', 'completed', 2000, ${at})`,
        [id, U.rider, i < 2 ? D.a : D.b, j, tariff, tax]);
    }
    // Driver A: one fare sent + its tip sent, one fare failed. Driver B: one fare held (no payout account yet).
    const pay = async (trip: string, kind: string, cents: number) => (await db.query(
      `INSERT INTO payments (trip_id, kind, status, authorized_cents, captured_cents) VALUES ($1, $2, 'captured', $3, $3) RETURNING id`, [trip, kind, cents])).rows[0].id;
    const transfer = (payment: string, trip: string, driver: string, cents: number, status: string, breakdown: object, reversed = 0) => db.query(
      `INSERT INTO driver_transfers (payment_id, trip_id, driver_id, amount_cents, reversed_cents, status, breakdown, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, ${at})`,
      [payment, trip, driver, cents, reversed, status, breakdown]);
    await transfer(await pay(TRIP[0]!, 'fare', 2000), TRIP[0]!, D.a, 1500, 'sent', { net_cents: 1300, tax_cents: 200, tip_cents: 0, platform_fee_cents: 500 }, 100);
    await transfer(await pay(TRIP[0]!, 'tip', 300), TRIP[0]!, D.a, 300, 'sent', { net_cents: 0, tax_cents: 0, tip_cents: 300 });
    await transfer(await pay(TRIP[1]!, 'fare', 2000), TRIP[1]!, D.a, 1500, 'failed', { net_cents: 1300, tax_cents: 200, tip_cents: 0, platform_fee_cents: 500 });
    await transfer(await pay(TRIP[2]!, 'fare', 2000), TRIP[2]!, D.b, 1500, 'held', { net_cents: 1300, tax_cents: 200, tip_cents: 0, platform_fee_cents: 500 });
    const { challenge_id, dev_code } = (await app.inject({ method: 'POST', url: '/v1/auth/otp/start', payload: { email: STAFF_EMAIL, role: 'admin' } })).json();
    staff = `Bearer ${(await app.inject({ method: 'POST', url: '/v1/auth/otp/verify', payload: { challenge_id, code: dev_code } })).json().access_token}`;
  });

  afterAll(async () => { await cleanup(); await app.close(); await db.end(); });

  it('is for staff only and checks the dates', async () => {
    expect((await app.inject({ url: '/v1/admin/reports/payouts?from=2026-12-07&to=2026-12-14' })).statusCode).toBe(401);
    const bad = await app.inject({ url: '/v1/admin/reports/payouts?from=2026-12-14&to=2026-12-07', headers: { authorization: staff } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toBe('invalid_period');
  });

  it('adds up each driver by where the money is', async () => {
    const r = await app.inject({ url: '/v1/admin/reports/payouts?from=2026-12-07&to=2026-12-14', headers: { authorization: staff } });
    expect(r.statusCode).toBe(200);
    const body = r.json();
    const a = body.drivers.find((d: { driver_id: string }) => d.driver_id === D.a);
    const b = body.drivers.find((d: { driver_id: string }) => d.driver_id === D.b);
    expect(a).toMatchObject({ full_name: 'Alain Avance', trips: 2, earned_cents: 3300, tips_cents: 300, tax_cents: 400, fee_cents: 1000, reversed_cents: 100, sent_cents: 1700, held_cents: 0, failed_cents: 1500, payouts_ready: true });
    expect(b).toMatchObject({ trips: 1, earned_cents: 1500, held_cents: 1500, payouts_ready: false });
    expect(body.failed.some((f: { driver_id: string; amount_cents: number }) => f.driver_id === D.a && f.amount_cents === 1500)).toBe(true);
    // Outside the period: nothing from these drivers.
    const other = (await app.inject({ url: '/v1/admin/reports/payouts?from=2026-11-01&to=2026-12-01', headers: { authorization: staff } })).json();
    expect(other.drivers.some((d: { driver_id: string }) => d.driver_id === D.a || d.driver_id === D.b)).toBe(false);
  });

  it('exports CSV', async () => {
    const r = await app.inject({ url: '/v1/admin/reports/payouts?from=2026-12-07&to=2026-12-14&format=csv', headers: { authorization: staff } });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toContain('text/csv');
    expect(r.body).toContain('Alain Avance,+18195550682,2,33.00,3.00,4.00,10.00,1.00,17.00,0.00,15.00,oui');
  });
});
