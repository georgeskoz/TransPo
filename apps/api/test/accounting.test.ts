// Accounting pages' API: summary, ledger, journal, GST/QST remittance, driver statements, Stripe
// reconciliation, CSV, roles. Needs DATABASE_URL. Ids 5a-series, phones +1819555066x.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { driverShare, fareTaxes, presets, quote } from '@transpo/pricing';
const { CTQ_DAY, QC_TAX } = presets;
import { buildApp, createPool, type RouteProvider } from '../src/app';
import { FakeGateway } from '../src/payments/fake-gateway';
import { staffLogin } from './staff-login';

const url = process.env.DATABASE_URL;
const fixedRoute: RouteProvider = { async route() { return { distance_m: 5_000, duration_s: 600 }; } };

const U = { rider: '10000000-0000-0000-0000-0000000005a1', a: '10000000-0000-0000-0000-0000000005a2', b: '10000000-0000-0000-0000-0000000005a3', staff: '10000000-0000-0000-0000-0000000005a4', disp: '10000000-0000-0000-0000-0000000005a5' };
const D = { a: '20000000-0000-0000-0000-0000000005a2', b: '20000000-0000-0000-0000-0000000005a3' };
const TRIP = ['30000000-0000-4000-8000-0000000005a1', '30000000-0000-4000-8000-0000000005a2'];
const PHONE = { rider: '+18195550661', a: '+18195550662', b: '+18195550663' };
const STAFF = 'accounting-staff@transpo.test';
const DISP = 'accounting-disp@transpo.test';
const PERIOD = 'from=2026-11-30&to=2026-12-01';

describe.skipIf(!url)('accounting (PostGIS)', () => {
  const db = createPool(url);
  const gateway = new FakeGateway();
  const app = buildApp({
    db, routes: fixedRoute, push: null,
    auth: { secret: 'test-secret-test-secret-test-secret-1234', sender: { async send() {} }, exposeCodes: true },
    payments: { gateway, taxRemitter: 'driver', driverReturnUrl: 'x://p', driverRefreshUrl: 'x://p', platform: { name: 'TransPo', gst_hst_number: null, qst_number: null } },
  });
  const q = quote(CTQ_DAY, QC_TAX, { service_type: 'taxi', operator_type: 'taxi', distance_m: 10_000, wait_seconds: 60, platform_fee_rate: 0.25 });
  const share = driverShare(q, QC_TAX, 'driver', { feeTax: true });
  const ft = fareTaxes(q, QC_TAX);
  const breakdown = { ...share, tax_remitter: 'driver', platform_fee_cents: q.driver_payout.platform_fee_cents, fare_gst_cents: ft.gst_cents, fare_qst_cents: ft.qst_cents };
  let staff = ''; let disp = '';

  async function cleanup() {
    await db.query(`DELETE FROM refunds WHERE trip_id = ANY($1)`, [TRIP]);
    await db.query(`DELETE FROM driver_transfers WHERE trip_id = ANY($1)`, [TRIP]);
    await db.query(`DELETE FROM payments WHERE trip_id = ANY($1)`, [TRIP]);
    await db.query(`DELETE FROM trips WHERE id = ANY($1)`, [TRIP]);
    await db.query(`DELETE FROM drivers WHERE id = ANY($1)`, [Object.values(D)]);
    await db.query(`DELETE FROM staff_members WHERE user_id = ANY($1)`, [[U.staff, U.disp]]);
    await db.query(`DELETE FROM auth_sessions WHERE user_id = ANY($1)`, [Object.values(U)]);
    await db.query(`DELETE FROM users WHERE id = ANY($1)`, [Object.values(U)]);
  }

  beforeAll(async () => {
    await cleanup();
    const j = (await db.query(`SELECT id FROM jurisdictions WHERE code = 'CA-QC'`)).rows[0].id;
    const ms = (await db.query(`SELECT id FROM market_settings WHERE jurisdiction_id = $1 ORDER BY version DESC LIMIT 1`, [j])).rows[0]?.id ?? null;
    const tariff = (await db.query(`SELECT id FROM tariff_profiles LIMIT 1`)).rows[0].id;
    const tax = (await db.query(`SELECT id FROM tax_profiles LIMIT 1`)).rows[0].id;
    await db.query(`INSERT INTO users (id, phone_e164, email, full_name) VALUES ($1, $6, NULL, 'Rita Rider'), ($2, $7, NULL, 'Alain Avance'), ($3, $8, NULL, 'Bea Bloquee'), ($4, NULL, $9, 'Sam Compta'), ($5, NULL, $10, 'Dan Disp')`,
      [U.rider, U.a, U.b, U.staff, U.disp, PHONE.rider, PHONE.a, PHONE.b, STAFF, DISP]);
    await db.query(`INSERT INTO staff_members (user_id, staff_role) VALUES ($1, 'finance'), ($2, 'dispatcher')`, [U.staff, U.disp]);
    await db.query(`INSERT INTO drivers (id, user_id, driver_class, status, taxi_approved, gst_hst_number, qst_number) VALUES ($1, $2, 'taxi_and_delivery', 'approved', true, '123456789RT0001', '1234567890TQ0001'), ($3, $4, 'taxi_and_delivery', 'approved', true, NULL, NULL)`, [D.a, U.a, D.b, U.b]);
    const at = "'2026-11-30 15:00:00-05'";
    for (const [i, id] of TRIP.entries()) {
      await db.query(
        `INSERT INTO trips (id, service_type, customer_id, driver_id, jurisdiction_id, tariff_id, tax_profile_id, pickup_point, dropoff_point, status, total_cents, requested_at, completed_at, quote, final_quote, charged_cents, platform_fee_cents, market_setting_id, tax_remitter)
         VALUES ($1, 'taxi', $2, $3, $4, $5, $6, 'SRID=4326;POINT(-75.72 45.43)', 'SRID=4326;POINT(-75.70 45.44)', 'completed', $7, ${at}, ${at}, $8, $8, $7, $9, $10, 'driver')`,
        [id, U.rider, i === 0 ? D.a : D.b, j, tariff, tax, q.total_cents, q, q.driver_payout.platform_fee_cents, ms]);
    }
    const pay = async (trip: string, kind: string, cents: number, ch: string) => (await db.query(
      `INSERT INTO payments (trip_id, kind, status, authorized_cents, captured_cents, stripe_charge_id, created_at, updated_at) VALUES ($1, $2, 'captured', $3, $3, $4, ${at}, ${at}) RETURNING id`, [trip, kind, cents, ch])).rows[0].id;
    // Trip A: fare paid out, a $3 tip paid out, then a $5 refund with $2 taken back from the driver.
    const fareA = await pay(TRIP[0]!, 'fare', q.total_cents, 'ch_test_5a1');
    await db.query(`INSERT INTO driver_transfers (payment_id, trip_id, driver_id, amount_cents, reversed_cents, status, stripe_transfer_id, breakdown, created_at, sent_at) VALUES ($1, $2, $3, $4, 200, 'sent', 'tr_test_5a1', $5, ${at}, ${at})`,
      [fareA, TRIP[0], D.a, share.amount_cents, breakdown]);
    const tipA = await pay(TRIP[0]!, 'tip', 300, 'ch_test_5a2');
    await db.query(`INSERT INTO driver_transfers (payment_id, trip_id, driver_id, amount_cents, status, stripe_transfer_id, breakdown, created_at, sent_at) VALUES ($1, $2, $3, 300, 'sent', 'tr_test_5a2', '{"tip_cents":300}', ${at}, ${at})`, [tipA, TRIP[0], D.a]);
    await db.query(`UPDATE payments SET refunded_cents = 500 WHERE id = $1`, [fareA]);
    await db.query(`INSERT INTO refunds (payment_id, trip_id, stripe_refund_id, amount_cents, reversal_cents, reason, status, created_at) VALUES ($1, $2, 're_test_5a1', 500, 200, 'detour', 'succeeded', '2026-11-30 18:00:00-05')`, [fareA, TRIP[0]]);
    // Trip B: driver hasn't set up payouts: held.
    const fareB = await pay(TRIP[1]!, 'fare', q.total_cents, 'ch_test_5a3');
    await db.query(`INSERT INTO driver_transfers (payment_id, trip_id, driver_id, amount_cents, status, breakdown, created_at) VALUES ($1, $2, $3, $4, 'held', $5, ${at})`, [fareB, TRIP[1], D.b, share.amount_cents, breakdown]);
    // What Stripe's balance shows: everything matches except the tip (Stripe says $2.99) and an unknown charge.
    const t = '2026-11-30T20:00:00.000Z';
    gateway.balance.push(
      { id: 'txn_1', type: 'charge', source_id: 'ch_test_5a1', amount_cents: q.total_cents, fee_cents: 100, net_cents: q.total_cents - 100, created: t },
      { id: 'txn_2', type: 'charge', source_id: 'ch_test_5a2', amount_cents: 299, fee_cents: 39, net_cents: 260, created: t },
      { id: 'txn_3', type: 'charge', source_id: 'ch_test_5a3', amount_cents: q.total_cents, fee_cents: 100, net_cents: q.total_cents - 100, created: t },
      { id: 'txn_4', type: 'transfer', source_id: 'tr_test_5a1', amount_cents: -share.amount_cents, fee_cents: 0, net_cents: -share.amount_cents, created: t },
      { id: 'txn_5', type: 'transfer', source_id: 'tr_test_5a2', amount_cents: -300, fee_cents: 0, net_cents: -300, created: t },
      { id: 'txn_6', type: 'refund', source_id: 're_test_5a1', amount_cents: -500, fee_cents: 0, net_cents: -500, created: '2026-11-30T23:00:00.000Z' },
      { id: 'txn_7', type: 'transfer_refund', source_id: 'tr_test_5a1', amount_cents: 200, fee_cents: 0, net_cents: 200, created: '2026-11-30T23:00:00.000Z' },
      { id: 'txn_8', type: 'charge', source_id: 'ch_unknown_5a', amount_cents: 1234, fee_cents: 66, net_cents: 1168, created: t },
    );
    staff = `Bearer ${(await staffLogin(app, db, STAFF)).json().access_token}`;
    disp = `Bearer ${(await staffLogin(app, db, DISP)).json().access_token}`;
  });

  afterAll(async () => { await cleanup(); await app.close(); await db.end(); });
  const get = (path: string, who = staff) => app.inject({ url: path, headers: { authorization: who } });

  it('is for finance and admins only, and checks the dates', async () => {
    expect((await app.inject({ url: `/v1/admin/accounting/summary?${PERIOD}` })).statusCode).toBe(401);
    expect((await get(`/v1/admin/accounting/summary?${PERIOD}`, disp)).statusCode).toBe(403);
    expect((await get('/v1/admin/accounting/summary?from=2026-12-01&to=2026-11-30')).statusCode).toBe(400);
  });

  it('sums the day: sales, refunds, taxes, TransPo fee with its tax, payouts', async () => {
    const r = await get(`/v1/admin/accounting/summary?${PERIOD}&market=CA-QC&group=day`);
    expect(r.statusCode).toBe(200);
    const t = r.json().total;
    expect(t.trips).toBe(2);
    expect(t.charged_cents).toBe(2 * q.total_cents + 300);
    expect(t.refunded_cents).toBe(500);
    expect(t.platform_fee_tax_cents).toBeGreaterThan(0);
    expect(t.paid_out_cents).toBe(share.amount_cents + 300 - 200);
    expect(t.held_cents).toBe(share.amount_cents);
    expect(r.json().rows).toHaveLength(1);
    // Another market: nothing.
    expect((await get(`/v1/admin/accounting/summary?${PERIOD}&market=CA-ON-OTTAWA`)).json().total.trips).toBe(0);
  });

  it('lists the ledger and a balanced journal, also as CSV', async () => {
    const l = (await get(`/v1/admin/accounting/ledger?${PERIOD}&market=CA-QC`)).json();
    const mine = l.entries.filter((e: { trip_id: string }) => TRIP.includes(e.trip_id));
    expect(mine.map((e: { kind: string }) => e.kind).sort()).toEqual(['charge', 'charge', 'charge', 'payout', 'payout', 'payout', 'payout_reversal', 'refund']);
    const j = (await get(`/v1/admin/accounting/journal?${PERIOD}&market=CA-QC`)).json();
    const lines = j.lines.filter((x: { trip_id: string }) => TRIP.includes(x.trip_id));
    expect(lines.reduce((s: number, x: { debit_cents: number; credit_cents: number }) => s + x.debit_cents - x.credit_cents, 0)).toBe(0);
    const c = await get(`/v1/admin/accounting/journal?${PERIOD}&format=csv`);
    expect(c.headers['content-type']).toContain('text/csv');
    expect(c.body).toContain('TVQ à remettre');
  });

  it('GST/QST: TransPo remits tax on the redevance and on its fee; drivers file their fare tax', async () => {
    const r = (await get(`/v1/admin/accounting/tax?${PERIOD}&market=CA-QC`)).json();
    const line = (c: string) => r.lines.find((l: { code: string }) => l.code === c);
    expect(line('platform_fee').amounts.QST).toBeGreaterThan(0);
    expect(line('fare_driver').amounts.QST).toBeGreaterThan(0);
    expect(line('reg_fees').trips).toBeGreaterThanOrEqual(2);
    expect(r.transpo_total.QST).toBe(line('reg_fees').amounts.QST + line('platform_fee').amounts.QST + line('fare_transpo').amounts.QST);
  });

  it("gives each driver's statement, with what is still owed", async () => {
    const list = (await get(`/v1/admin/accounting/drivers?${PERIOD}`)).json().drivers;
    expect(list.find((d: { driver_id: string }) => d.driver_id === D.b)).toMatchObject({ held_cents: share.amount_cents, owed_cents: share.amount_cents });
    const s = (await get(`/v1/admin/accounting/drivers/${D.a}/statement?${PERIOD}`)).json();
    expect(s.driver).toMatchObject({ full_name: 'Alain Avance', qst_number: '1234567890TQ0001' });
    expect(s.totals).toMatchObject({ trips: 1, tips_cents: 300, refunds_taken_back_cents: 200, owed_cents: 0 });
    // Net of the refund, which gives back the same share of the fee and its tax.
    expect(s.totals.platform_fee_tax.QST).toBeGreaterThan(0);
    expect(s.totals.platform_fee_tax.QST).toBeLessThan(share.platform_fee_taxes.QST!);
    expect(s.quick_method).not.toBeNull();
    expect((await get(`/v1/admin/accounting/drivers/${D.a}/statement?${PERIOD}&format=csv`)).body).toContain('frais_transpo');
  });

  it('reconciles with Stripe', async () => {
    const r = (await get(`/v1/admin/accounting/stripe?${PERIOD}`)).json();
    const row = (id: string) => r.rows.find((x: { stripe_id: string }) => x.stripe_id === id);
    expect(row('ch_test_5a1').status).toBe('ok');
    expect(row('ch_test_5a2')).toMatchObject({ status: 'amount_differs', transpo_cents: 300, stripe_cents: 299 });
    expect(row('re_test_5a1').status).toBe('ok');
    expect(r.rows.find((x: { kind: string; stripe_id: string }) => x.kind === 'payout_reversal' && x.stripe_id === 'tr_test_5a1').status).toBe('ok');
    expect(row('tr_test_5a1').status).toBe('ok');
    expect(row('ch_unknown_5a').status).toBe('missing_in_transpo');
    expect(r.stripe_fees_cents).toBeGreaterThanOrEqual(305);
  });
});
