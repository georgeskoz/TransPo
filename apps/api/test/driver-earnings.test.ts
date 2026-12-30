// Driver earnings by period, one ride in full, home address. The pure pay lines need no database; the rest
// needs DATABASE_URL (migrated + seeded). Ids end in 9fX, phones +1819555092x.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, createPool, type RouteProvider } from '../src/app';
import { earningLines } from '../src/driver-earnings';

const url = process.env.DATABASE_URL;
const fixedRoute: RouteProvider = { async route() { return { distance_m: 5_000, duration_s: 600 }; } };
const U = { driver: '10000000-0000-0000-0000-0000000009f1', other: '10000000-0000-0000-0000-0000000009f2', rider: '10000000-0000-0000-0000-0000000009f3' };
const DRIVER = '20000000-0000-0000-0000-0000000009f1', OTHER = '20000000-0000-0000-0000-0000000009f2';
const id = (n: number) => `30000000-0000-4000-8000-0000000009f${n}`;
const CARD = id(1), CASH = id(2), COMPANY = id(3), CANCELLED = id(4), DEC31 = id(5), JAN1 = id(6), PACKAGE = id(7), UNPAID_HAIL = id(8), UNPAID_TAXI = id(9);
const PHONE = { driver: '+18195550921', other: '+18195550922', rider: '+18195550923' };

/** $20.00 fare + $0.90 levy, 25% fee: GST 1.05 + QST 2.08 on 20.90 (fare part 1.00 + 2.00), fee 5.00 + GST 0.25 + QST 0.50. */
const QUOTE = { fare_cents: 2000, surcharges: [], fees: [{ code: 'QC_REDEVANCE', amount_cents: 90 }], taxes: [], subtotal_cents: 2090, tax_total_cents: 313, total_before_tip_cents: 2403,
  tip_cents: 0, total_cents: 2403, driver_payout: { platform_fee_cents: 500, net_to_driver_cents: 1500 } };
/** The driver files the tax: 1500 + 300 - 75. */
const BREAKDOWN = { net_cents: 1500, tax_cents: 300, tip_cents: 0, platform_fee_cents: 500, platform_fee_tax_cents: 75, platform_fee_taxes: { GST: 25, QST: 50 }, fare_gst_cents: 100, fare_qst_cents: 200, amount_cents: 1725 };
const total = (l: { amount_cents: number }[]) => l.reduce((n, x) => n + x.amount_cents, 0);

describe('how a ride\'s pay is worked out', () => {
  const base = { payment_method: 'card', cash_cents: 0, invoice_cents: 0, quote: QUOTE, platform_fee_cents: 500 };
  const fare = { kind: 'fare' as const, status: 'sent' as const, amount_cents: 1725, reversed_cents: 0, breakdown: BREAKDOWN };

  it('lists fare, GST/QST received, TransPo\'s fee and the GST/QST on it', () => {
    const r = earningLines({ ...base, transfers: [fare] });
    expect(r.total_cents).toBe(1725);
    expect(r.lines).toEqual([{ code: 'fare', amount_cents: 2000 }, { code: 'gst', amount_cents: 100 }, { code: 'qst', amount_cents: 200 },
      { code: 'platform_fee', amount_cents: -500 }, { code: 'fee_gst', amount_cents: -25 }, { code: 'fee_qst', amount_cents: -50 }]);
  });
  it('adds the tip given after the ride, takes refunds off, and shows what is not paid yet', () => {
    const r = earningLines({ ...base, transfers: [{ ...fare, amount_cents: 1600, reversed_cents: 200 }, { kind: 'tip', status: 'held', amount_cents: 300, reversed_cents: 0, breakdown: {} }] });
    expect(r.total_cents).toBe(1700);
    expect(total(r.lines)).toBe(1700);
    expect(r.lines).toContainEqual({ code: 'tip', amount_cents: 300 });
    expect(r.lines).toContainEqual({ code: 'refund', amount_cents: -200 });
    expect(r.lines).toContainEqual({ code: 'unpaid', amount_cents: -125 });
  });
  it('a failed transfer counts for nothing yet', () => {
    const r = earningLines({ ...base, transfers: [{ ...fare, status: 'failed' }] });
    expect(r.total_cents).toBe(0);
    expect(total(r.lines)).toBe(0);
  });
  it('no tax lines when TransPo files the tax for the driver', () => {
    const r = earningLines({ ...base, transfers: [{ ...fare, amount_cents: 1425, breakdown: { ...BREAKDOWN, tax_cents: 0, tax_remitted_for_driver_cents: 300 } }] });
    expect(r.lines.map((x) => x.code)).toEqual(['fare', 'platform_fee', 'fee_gst', 'fee_qst']);
    expect(total(r.lines)).toBe(1425);
  });
  it('a finished trip whose payment has not gone through shows what the driver earned', () => {
    const r = earningLines({ ...base, payment_method: null, pending_cents: 1500, transfers: [] });
    expect(r).toEqual({ total_cents: 1500, lines: [{ code: 'fare', amount_cents: 2000 }, { code: 'platform_fee', amount_cents: -500 }] });
  });
  it('company accounts and cash', () => {
    const inv = earningLines({ ...base, payment_method: 'invoice', invoice_cents: 1725, transfers: [] });
    expect(inv.lines.at(-1)).toEqual({ code: 'taxes_net', amount_cents: 225 });
    expect(total(inv.lines)).toBe(1725);
    expect(earningLines({ ...base, payment_method: 'cash', cash_cents: 2400, transfers: [] })).toEqual({ total_cents: 2400, lines: [{ code: 'cash', amount_cents: 2400 }] });
  });
  it('a cash ride shows the driver\'s share, with cash above or under the fare', () => {
    const cash = (kept: number) => earningLines({ ...base, payment_method: 'cash', cash_cents: kept, cash_breakdown: BREAKDOWN, transfers: [] });
    expect(cash(1725)).toEqual(earningLines({ ...base, transfers: [fare] }));
    expect(cash(1925).lines).toContainEqual({ code: 'tip', amount_cents: 200 });
    expect(cash(1625).lines.at(-1)).toEqual({ code: 'cash_less', amount_cents: -100 });
    for (const k of [1725, 1925, 1625]) expect(total(cash(k).lines)).toBe(k);
  });
});

describe.skipIf(!url)('driver earnings by period and ride details (PostGIS)', () => {
  const db = createPool(url);
  const app = buildApp({ db, routes: fixedRoute, push: null, auth: { secret: 'test-secret-test-secret-test-secret-1234', sender: { async send() {} }, exposeCodes: true } });
  let driver = '', other = '', rider = '';
  const trips = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(id);

  async function signIn(phone: string, role: 'rider' | 'driver') {
    const { challenge_id, dev_code } = (await app.inject({ method: 'POST', url: '/v1/auth/otp/start', payload: { phone, role } })).json();
    return `Bearer ${(await app.inject({ method: 'POST', url: '/v1/auth/otp/verify', payload: { challenge_id, code: dev_code } })).json().access_token}`;
  }
  const call = (method: 'GET' | 'PUT' | 'POST', path: string, auth: string, payload?: object) => app.inject({ method, url: path, headers: { authorization: auth }, payload });
  const period = async (p: string, date?: string) => (await call('GET', `/v1/drivers/me/earnings/period?period=${p}${date ? `&date=${date}` : ''}`, driver)).json();

  async function cleanup() {
    await db.query(`DELETE FROM driver_transfers WHERE trip_id = ANY($1)`, [trips]);
    await db.query(`DELETE FROM payments WHERE trip_id = ANY($1)`, [trips]);
    await db.query(`DELETE FROM trips WHERE id = ANY($1)`, [trips]);
    await db.query(`DELETE FROM drivers WHERE id = ANY($1)`, [[DRIVER, OTHER]]);
    await db.query(`DELETE FROM auth_sessions WHERE user_id = ANY($1)`, [Object.values(U)]);
    await db.query(`DELETE FROM users WHERE id = ANY($1)`, [Object.values(U)]);
    await db.query(`DELETE FROM otp_challenges WHERE destination = ANY($1)`, [Object.values(PHONE)]);
  }
  /** `end`: local wall-clock time of the drop-off. */
  async function trip(tripId: string, end: string, method: string | null, more: { status?: string; cash?: number; invoice?: number } = {}) {
    const j = (await db.query(`SELECT id FROM jurisdictions WHERE code = 'CA-QC'`)).rows[0].id;
    const tariff = (await db.query(`SELECT id FROM tariff_profiles LIMIT 1`)).rows[0].id;
    const tax = (await db.query(`SELECT id FROM tax_profiles LIMIT 1`)).rows[0].id;
    const cancelled = more.status === 'cancelled';
    await db.query(
      `INSERT INTO trips (id, service_type, customer_id, driver_id, jurisdiction_id, tariff_id, tax_profile_id, pickup_point, dropoff_point, pickup_address, dropoff_address,
                          status, total_cents, charged_cents, platform_fee_cents, payment_method, cash_collected_cents, invoice_driver_cents, quote, final_quote, distance_m,
                          requested_at, matched_at, arrived_at, started_at, completed_at, cancelled_at)
       SELECT $1, 'taxi', $2, $3, $4, $5, $6, 'SRID=4326;POINT(-75.72 45.43)', 'SRID=4326;POINT(-75.70 45.44)', '1 rue A', '2 rue B', $7, 2100, $8, 500, $9, $10, $11,
              '{"total_cents": 2100, "tax_total_cents": 0, "driver_payout": {}}', $12, 5000, e - interval '30 minutes', e - interval '28 minutes', e - interval '22 minutes', e - interval '20 minutes',
              CASE WHEN $7 = 'completed' THEN e END, CASE WHEN $7 = 'cancelled' THEN e END
         FROM (SELECT $13::timestamp AT TIME ZONE 'America/Toronto' AS e) x`,
      [tripId, U.rider, DRIVER, j, tariff, tax, more.status ?? 'completed', cancelled ? null : 2403, method, more.cash ?? null, more.invoice ?? null, cancelled ? null : JSON.stringify(QUOTE), end]);
  }
  async function paid(tripId: string, kind: 'fare' | 'tip', captured: number, share: number, breakdown: object) {
    const p = (await db.query(`INSERT INTO payments (trip_id, kind, status, authorized_cents, captured_cents) VALUES ($1, $2, 'captured', $3, $3) RETURNING id`, [tripId, kind, captured])).rows[0].id;
    await db.query(`INSERT INTO driver_transfers (payment_id, trip_id, driver_id, amount_cents, status, breakdown) VALUES ($1, $2, $3, $4, 'sent', $5)`, [p, tripId, DRIVER, share, breakdown]);
  }

  beforeAll(async () => {
    await cleanup();
    await db.query(`INSERT INTO users (id, phone_e164, full_name) VALUES ($1, $4, 'Eve Earner'), ($2, $5, 'Otto Other'), ($3, $6, 'Marie Claude Lavoie')`,
      [U.driver, U.other, U.rider, PHONE.driver, PHONE.other, PHONE.rider]);
    await db.query(`INSERT INTO drivers (id, user_id, driver_class, status, active_mode, taxi_approved) VALUES ($1, $2, 'taxi_and_delivery', 'approved', 'offline', true), ($3, $4, 'delivery_only', 'approved', 'offline', false)`,
      [DRIVER, U.driver, OTHER, U.other]);
    // Tuesday 2025-03-11 (week of Monday the 10th), late in the evening: already the 12th in UTC.
    await trip(CARD, '2025-03-11 22:30', 'card');
    await paid(CARD, 'fare', 2403, 1725, BREAKDOWN);
    await paid(CARD, 'tip', 300, 300, { net_cents: 0, tax_cents: 0, tip_cents: 300, amount_cents: 300 });
    await trip(CASH, '2025-03-12 09:00', 'cash', { cash: 2400 });
    await trip(COMPANY, '2025-03-20 09:00', 'invoice', { invoice: 1725 });
    await trip(CANCELLED, '2025-03-11 12:00', null, { status: 'cancelled' });
    await trip(DEC31, '2024-12-31 23:59', 'cash', { cash: 1000 });
    await trip(JAN1, '2025-01-01 00:00', 'cash', { cash: 700 });
    await db.query(`INSERT INTO driver_online_sessions (driver_id, started_at, ended_at) VALUES ($1, '2025-03-11 22:00'::timestamp AT TIME ZONE 'America/Toronto', '2025-03-12 01:00'::timestamp AT TIME ZONE 'America/Toronto')`, [DRIVER]);
    await db.query(`INSERT INTO trip_locations (trip_id, driver_id, point, recorded_at) SELECT $1, $2, ST_SetSRID(ST_MakePoint(-75.72 + n * 0.00002, 45.43), 4326),
                     ('2025-03-11 22:05'::timestamp AT TIME ZONE 'America/Toronto') + n * interval '1 second' FROM generate_series(0, 999) n`, [CARD, DRIVER]);
    driver = await signIn(PHONE.driver, 'driver'); other = await signIn(PHONE.other, 'driver'); rider = await signIn(PHONE.rider, 'rider');
  });
  afterAll(async () => { await cleanup(); await app.close(); await db.end(); });

  it('one day: local midnight, tip after the ride, hours online, trips of that day', async () => {
    const d = await period('day', '2025-03-11');
    expect(d).toMatchObject({ from: '2025-03-11', to: '2025-03-12', current: false, total_cents: 2025, card_cents: 2025, cash_cents: 0, tips_cents: 300, bars: [] });
    // 22:00 to midnight; (2025 - 300) over 2 hours.
    expect(d.stats).toMatchObject({ completed: 1, cancelled: 1, not_taken: 0, online_seconds: 7200, per_hour_cents: 863 });
    expect(d.trips.map((t: { id: string }) => t.id)).toEqual([CARD, CANCELLED]);
    expect(d.trips[0]).toMatchObject({ card_cents: 2025, tip_cents: 300 });
    // Driver 1500 + 300 tip - 75; taxes 313 + 75; levy 90. The parts add up to what the customer paid.
    expect(d.fare_breakdown).toEqual({ customer_cents: 2703, driver_cents: 1725, fee_cents: 500, tax_cents: 388, other_cents: 90 });
  });

  it('a delivered package counts even when its payment has not gone through (payments off)', async () => {
    await trip(PACKAGE, '2024-05-07 10:00', null);
    await db.query(`UPDATE trips SET service_type = 'parcel' WHERE id = $1`, [PACKAGE]);
    await trip(UNPAID_HAIL, '2024-05-07 11:00', null);
    await db.query(`UPDATE trips SET street_hail = true WHERE id = $1`, [UNPAID_HAIL]);
    const d = await period('day', '2024-05-07');
    expect(d).toMatchObject({ total_cents: 1500, card_cents: 0, pending_cents: 1500 });
    expect(d.services).toContainEqual(expect.objectContaining({ service: 'parcel', trips: 1, pending_cents: 1500 }));
    expect(d.trips.map((t: { id: string; pending_cents: number }) => [t.id, t.pending_cents])).toEqual([[UNPAID_HAIL, 0], [PACKAGE, 1500]]);
    expect((await period('week', '2024-05-07')).bars[1]).toMatchObject({ total_cents: 1500 });
    const list = (await call('GET', '/v1/drivers/me/trips', driver)).json();
    expect(list.trips.find((t: { id: string }) => t.id === PACKAGE)).toMatchObject({ pending_cents: 1500 });
    expect((await call('GET', `/v1/drivers/me/trips/${PACKAGE}`, driver)).json()).toMatchObject({ service_type: 'parcel', earnings: { total_cents: 1500, pending: true } });
    // Once it is paid, only the transfer counts.
    await paid(PACKAGE, 'fare', 2403, 1725, BREAKDOWN);
    expect(await period('day', '2024-05-07')).toMatchObject({ total_cents: 1725, card_cents: 1725, pending_cents: 0 });
  });

  it('a taxi ride with no cash and no card payment (payments off) counts too, and is in the customer\'s list', async () => {
    await trip(UNPAID_TAXI, '2024-06-04 21:46', null);
    expect(await period('day', '2024-06-04')).toMatchObject({ total_cents: 1500, pending_cents: 1500, trips: [{ id: UNPAID_TAXI, service_type: 'taxi', pending_cents: 1500 }] });
    const mine = (await call('GET', '/v1/me/trips?limit=100', rider)).json();
    expect(mine.trips.find((t: { id: string }) => t.id === UNPAID_TAXI)).toMatchObject({ status: 'completed', service_type: 'taxi', fare_cents: 2403 });
  });

  it('week from Monday, month and year, with their bars', async () => {
    const w = await period('week', '2025-03-16');
    expect(w).toMatchObject({ from: '2025-03-10', to: '2025-03-17', total_cents: 4425, cash_cents: 2400 });
    expect(w.bars.map((b: { total_cents: number }) => b.total_cents)).toEqual([0, 2025, 2400, 0, 0, 0, 0]);
    const m = await period('month', '2025-03-05');
    expect(m).toMatchObject({ from: '2025-03-01', to: '2025-04-01', total_cents: 6150, invoice_cents: 1725 });
    expect(m.bars).toHaveLength(31);
    const y = await period('year', '2025-06-01');
    expect(y).toMatchObject({ from: '2025-01-01', to: '2026-01-01', total_cents: 6850 });
    expect(y.bars).toHaveLength(12);
    expect(y.bars[0]).toEqual({ from: '2025-01-01', total_cents: 700, trips: 1 });
    expect((await period('day', '2024-12-31')).total_cents).toBe(1000);
  });

  it('today by default, never the future, bad dates refused', async () => {
    const now = await period('day');
    expect(now).toMatchObject({ current: true, total_cents: 0, trips: [] });
    expect(now.stats.per_hour_cents).toBeNull();
    expect((await period('day', '2099-01-01')).from).toBe(now.from);
    expect((await call('GET', '/v1/drivers/me/earnings/period?period=day&date=2025-02-31', driver)).statusCode).toBe(400);
    expect((await call('GET', '/v1/drivers/me/earnings/period?period=decade', driver)).statusCode).toBe(400);
    expect((await call('GET', '/v1/drivers/me/earnings/period', rider)).statusCode).toBe(403);
  });

  it('one ride in full: customer, times, thinned route, pay; only the driver of the ride sees it', async () => {
    const t = (await call('GET', `/v1/drivers/me/trips/${CARD}`, driver)).json();
    expect(t).toMatchObject({ customer: { name: 'Marie L.' }, pickup: { address: '1 rue A' }, dropoff: { address: '2 rue B' }, estimate_cents: 2100, fare_cents: 2403,
      to_pickup_seconds: 360, ride_seconds: 1200, can_rate: false, my_stars: null, report: null });
    expect(JSON.stringify(t)).not.toContain('Lavoie');
    expect(JSON.stringify(t)).not.toContain(PHONE.rider);
    expect(t.path.length).toBeGreaterThan(100);
    expect(t.path.length).toBeLessThanOrEqual(202);
    expect(t.earnings.total_cents).toBe(2025);
    expect(total(t.earnings.lines)).toBe(2025);
    expect(t.fare_breakdown.driver_cents).toBe(1725);
    expect((await call('GET', `/v1/drivers/me/trips/${CASH}`, driver)).json().earnings).toEqual({ total_cents: 2400, lines: [{ code: 'cash', amount_cents: 2400 }] });
    expect((await call('GET', `/v1/drivers/me/trips/${CARD}`, other)).statusCode).toBe(404);
    expect((await call('GET', '/v1/drivers/me/trips/nope', driver)).statusCode).toBe(404);
  });

  it('home address: checked, tidied, private to the driver and document reviewers', async () => {
    expect((await call('GET', '/v1/drivers/me/address', driver)).json()).toEqual({ address: null });
    const ok = await call('PUT', '/v1/drivers/me/address', driver, { line: ' 25 rue Laurier ', unit: '', city: 'Gatineau', province: 'QC', postal_code: 'j8x3w8' });
    expect(ok.json()).toEqual({ address: { line: '25 rue Laurier', unit: null, city: 'Gatineau', province: 'QC', postal_code: 'J8X 3W8' } });
    expect((await call('GET', '/v1/drivers/me/address', driver)).json().address.city).toBe('Gatineau');
    expect((await call('PUT', '/v1/drivers/me/address', driver, { line: 'x', city: 'Gatineau', province: 'QC', postal_code: '12345' })).json().error).toBe('invalid_address');
    expect(JSON.stringify((await call('GET', '/v1/drivers/me', driver)).json())).not.toContain('Laurier');
  });
});
