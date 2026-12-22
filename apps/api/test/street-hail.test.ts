// Street hails (no account), the pay page with a tip (fake Stripe Checkout), and meter pauses.
// Against PostgreSQL + PostGIS (migrated + seeded); skipped without DATABASE_URL.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { permitFieldKeys } from '@transpo/onboarding';
import { checkMeter, addFixes, pauseMeter, resumeMeter, startMeter } from '@transpo/pricing';
import { buildApp, createPool, type RouteProvider } from '../src/app';
import { bundledSchema } from '../src/schemas';
import { FakeGateway } from '../src/payments/fake-gateway';
import { closePauses } from '../src/live/routes';

const url = process.env.DATABASE_URL;
const fixedRoute: RouteProvider = { async route() { return { distance_m: 5_000, duration_s: 600 }; } };
const RIDEAU_CENTRE = { lat: 45.4255, lng: -75.6925 };
const LANSDOWNE = { lat: 45.4019, lng: -75.6835 };
const DRIVER_USER = '10000000-0000-0000-0000-0000000009d2';
const DRIVER = '20000000-0000-0000-0000-0000000009d1';
const PHONE = '+16135550702';

describe('meter pause (pricing)', () => {
  it('counts nothing while paused, and the server check takes pauses off the waiting allowed', () => {
    const t0 = 1_000_000;
    let m = startMeter(t0);
    m = addFixes(m, [{ lat: 45.40, lng: -75.70, at: t0 }, { lat: 45.40, lng: -75.70, at: t0 + 60_000 }]); // 1 min waiting
    expect(Math.round(m.wait_seconds)).toBe(60);
    m = pauseMeter(m, t0 + 60_000);
    m = addFixes(m, [{ lat: 45.40, lng: -75.70, at: t0 + 120_000 }, { lat: 45.41, lng: -75.70, at: t0 + 150_000 }]); // waiting + 1.1 km, paused
    expect(Math.round(m.wait_seconds)).toBe(60);
    expect(m.distance_m).toBe(0);
    m = resumeMeter(m, t0 + 150_000);
    m = addFixes(m, [{ lat: 45.42, lng: -75.70, at: t0 + 180_000 }]); // 1.1 km driven after resume
    expect(m.distance_m).toBeGreaterThan(1000);
    // Device claims 3 min waiting over a 3 min trip with a 1.5 min pause: cut to what is left (1.5 min).
    const checked = checkMeter({ distance_m: 0, wait_seconds: 180 }, [], t0, t0 + 180_000, [{ from: t0 + 60_000, to: t0 + 150_000 }]);
    expect(checked.wait_seconds).toBe(90);
    expect(closePauses([{ from: 5, to: null }, { from: 1, to: 2 }], 9)).toEqual([{ from: 1, to: 2 }, { from: 5, to: 9 }]);
  });
});

describe.skipIf(!url)('street hails (PostGIS + fake Stripe)', () => {
  const db = createPool(url);
  const gateway = new FakeGateway();
  const sent: { to: string; body: string }[] = [];
  const emails: { to: string; text: string }[] = [];
  const app = buildApp({
    db, routes: fixedRoute,
    auth: { secret: 'test-secret-test-secret-test-secret-1234', sender: { async send() {} }, exposeCodes: true },
    live: { rounds: 1, retryDelayMs: 0, config: { offer_timeout_sec: 2 } },
    platformFeeRate: 0.25,
    texts: { async send(m) { sent.push({ to: m.to, body: m.body }); } },
    receiptEmailer: { async send(to, _subject, text) { emails.push({ to, text }); } },
    payBase: 'https://api.transpo.test/pay',
    payments: {
      gateway, taxRemitter: 'driver', driverReturnUrl: 'transpodriver://payouts', driverRefreshUrl: 'transpodriver://payouts',
      platform: { name: 'TransPo Inc.', gst_hst_number: '111111111RT0001', qst_number: '1111111111TQ0001' },
    },
  });
  let h: Record<string, string> = {};
  const post = (path: string, payload: object) => app.inject({ method: 'POST', url: path, payload, headers: h });
  const form = (path: string, fields: Record<string, string>) =>
    app.inject({ method: 'POST', url: path, payload: new URLSearchParams(fields).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded' } });

  async function cleanup() {
    const trips = `SELECT id FROM trips WHERE driver_id = '${DRIVER}'`;
    for (const t of ['driver_transfers', 'payments', 'receipts', 'trip_locations', 'sev_transactions']) {
      await db.query(`DELETE FROM ${t} WHERE trip_id IN (${trips})`).catch(() => undefined);
    }
    await db.query(`DELETE FROM trips WHERE driver_id = $1`, [DRIVER]);
    await db.query(`DELETE FROM driver_permits WHERE driver_id = $1`, [DRIVER]);
    await db.query(`DELETE FROM drivers WHERE id = $1`, [DRIVER]);
  }

  beforeAll(async () => {
    await cleanup();
    await db.query(`DELETE FROM otp_challenges WHERE destination = $1`, [PHONE]);
    await db.query(`UPDATE users SET phone_e164 = NULL WHERE phone_e164 = $1 AND id <> $2`, [PHONE, DRIVER_USER]);
    await db.query(`INSERT INTO users (id, phone_e164, full_name) VALUES ($1, $2, 'Hail Driver') ON CONFLICT (id) DO UPDATE SET phone_e164 = EXCLUDED.phone_e164`, [DRIVER_USER, PHONE]);
    await db.query(`INSERT INTO drivers (id, user_id, driver_class, taxi_approved, status, active_mode) VALUES ($1, $2, 'taxi_and_delivery', true, 'approved', 'offline')`, [DRIVER, DRIVER_USER]);
    const schema = bundledSchema(['CA-ON-OTTAWA'], 'taxi_and_delivery')!;
    const j = (await db.query(`SELECT id FROM jurisdictions WHERE code = 'CA-ON-OTTAWA'`)).rows[0];
    for (const key of permitFieldKeys(schema)) {
      await db.query(`INSERT INTO driver_permits (driver_id, jurisdiction_id, permit_type, verified_status) VALUES ($1, $2, $3, 'verified')`, [DRIVER, j.id, key]);
    }
    const start = await app.inject({ method: 'POST', url: '/v1/auth/otp/start', payload: { phone: PHONE, role: 'driver' } });
    const { challenge_id, dev_code } = start.json();
    const res = await app.inject({ method: 'POST', url: '/v1/auth/otp/verify', payload: { challenge_id, code: dev_code } });
    h = { authorization: `Bearer ${res.json().access_token}` };
  });
  beforeEach(async () => { await app.live.dispatcher.settle(); });
  afterAll(async () => {
    await app.live.dispatcher.settle();
    await cleanup();
    await db.query(`DELETE FROM auth_sessions WHERE user_id = $1`, [DRIVER_USER]);
    await app.close();
    await db.end();
  });

  async function startHail() {
    const res = await post('/v1/drivers/me/street-hails', { pickup: RIDEAU_CENTRE, pickup_address: 'Rideau Centre' });
    expect(res.statusCode).toBe(201);
    const trip = res.json();
    expect(trip).toMatchObject({ status: 'in_progress', street_hail: true, service_type: 'taxi', pickup_address: 'Rideau Centre' });
    await db.query(`UPDATE trips SET started_at = now() - interval '10 minutes' WHERE id = $1`, [trip.id]);
    return trip;
  }

  it('starts a street hail with no customer, refuses a second one, sets destination and stops', async () => {
    const trip = await startHail();
    const row = (await db.query(`SELECT customer_id, driver_id, pay_token FROM trips WHERE id = $1`, [trip.id])).rows[0];
    expect(row.customer_id).toBeNull();
    expect(row.pay_token).toMatch(/^[A-Za-z0-9_-]{20,}$/);
    expect((await post('/v1/drivers/me/street-hails', { pickup: RIDEAU_CENTRE })).json().error).toBe('driver_busy');
    expect((await app.inject({ method: 'GET', url: `/v1/trips/${trip.id}/meter`, headers: h })).statusCode).toBe(200);

    const route = await app.inject({ method: 'PUT', url: `/v1/trips/${trip.id}/street-hail/route`, headers: h,
      payload: { dropoff: LANSDOWNE, dropoff_address: 'Lansdowne', stops: [{ ...RIDEAU_CENTRE, address: 'Stop A' }] } });
    expect(route.statusCode).toBe(200);
    expect(route.json()).toMatchObject({ dropoff_address: 'Lansdowne', stops: [{ address: 'Stop A' }] });
    const tooMany = Array.from({ length: 5 }, () => RIDEAU_CENTRE);
    expect((await app.inject({ method: 'PUT', url: `/v1/trips/${trip.id}/street-hail/route`, headers: h, payload: { dropoff: LANSDOWNE, stops: tooMany } })).json().error).toBe('too_many_stops');

    // Paid in cash at drop-off, with a pause on the meter.
    const now = Date.now();
    const done = await post(`/v1/trips/${trip.id}/status`, {
      status: 'completed', meter: { distance_m: 4_000, wait_seconds: 60 }, payment: { method: 'cash', collected_cents: 2000 },
      pauses: [{ from: now - 120_000, to: now - 60_000 }],
    });
    expect(done.statusCode).toBe(200);
    expect(done.json().payment.status).toBe('cash');
    const after = (await db.query(`SELECT payment_method, cash_collected_cents, charged_cents, platform_fee_cents, meter_pauses FROM trips WHERE id = $1`, [trip.id])).rows[0];
    expect(after).toMatchObject({ payment_method: 'cash', cash_collected_cents: 2000 });
    expect(after.platform_fee_cents).toBeGreaterThan(0);
    expect(after.meter_pauses).toHaveLength(1);
    const view = (await app.inject({ method: 'GET', url: `/v1/trips/${trip.id}/street-hail`, headers: h })).json();
    expect(view).toMatchObject({ status: 'paid_cash', pay_url: `https://api.transpo.test/pay/${row.pay_token}` });
    expect(view.qr_png).toMatch(/^data:image\/png;base64,/);
    // The code opens the receipt; it can be texted.
    const page = await app.inject({ method: 'GET', url: `/pay/${row.pay_token}` });
    expect(page.statusCode).toBe(200);
    expect(page.headers['content-security-policy']).toContain("form-action 'self' https://checkout.stripe.com");
    expect(page.body).toContain('Payé comptant');
    const r = await form(`/pay/${row.pay_token}/receipt`, { contact: '613 555 0199', lang: 'fr' });
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toContain('sent=1');
    expect(sent.at(-1)).toMatchObject({ to: '+16135550199' });
    expect(sent.at(-1)!.body).toContain(`/pay/${row.pay_token}`);
    // The driver sends it from the app, by text or email.
    expect(view.receipt_channels).toEqual({ email: true, sms: true });
    const path = `/v1/trips/${trip.id}/street-hail/receipt`;
    expect((await post(path, { contact: '819 555 0188', lang: 'en' })).json()).toEqual({ sent: true });
    expect(sent.at(-1)).toMatchObject({ to: '+18195550188' });
    expect((await post(path, { contact: 'cash@example.com', lang: 'en' })).json()).toEqual({ sent: true });
    expect(emails.at(-1)!.text).toContain(`/pay/${row.pay_token}?lang=en`);
    expect((await post(path, { contact: 'nobody', lang: 'en' })).json().error).toBe('receipt_contact_invalid');
  });

  it('pays by card on the pay page with a 15 % tip: receipt has the tip, driver gets share + tip', async () => {
    const trip = await startHail();
    const token = (await db.query(`SELECT pay_token FROM trips WHERE id = $1`, [trip.id])).rows[0].pay_token;
    // Before the end: no amount yet.
    expect((await app.inject({ method: 'GET', url: `/pay/${token}` })).body).toContain('en cours');
    const done = await post(`/v1/trips/${trip.id}/status`, { status: 'completed', meter: { distance_m: 4_000, wait_seconds: 60 } });
    expect(done.json().payment.status).toBe('awaiting_payment');
    const fare = (await db.query(`SELECT charged_cents FROM trips WHERE id = $1`, [trip.id])).rows[0].charged_cents;
    expect(fare).toBeGreaterThan(0);
    expect((await app.inject({ method: 'GET', url: `/v1/trips/${trip.id}/street-hail`, headers: h })).json()).toMatchObject({ status: 'awaiting_payment', card_available: true, charged_cents: fare });

    const page = await app.inject({ method: 'GET', url: `/pay/${token}?lang=en` });
    expect(page.body).toContain('Tip');
    expect(page.body).toContain('name="tip" value="15"');
    // A bad custom tip is refused; then 15 %.
    expect((await form(`/pay/${token}/checkout`, { tip: 'custom', custom: 'abc', lang: 'en' })).headers.location).toContain('error=tip');
    const first = await form(`/pay/${token}/checkout`, { tip: '10', lang: 'en' });
    const go = await form(`/pay/${token}/checkout`, { tip: '15', lang: 'en' });
    expect(go.statusCode).toBe(303);
    // The first page was closed when the passenger changed the tip.
    const firstId = new URL(first.headers.location as string).searchParams.get('session')!;
    expect(gateway.checkouts.get(firstId)!.status).toBe('expired');
    const stripeUrl = new URL(go.headers.location as string);
    const tip = Math.round(fare * 0.15);
    expect(gateway.checkouts.get(stripeUrl.searchParams.get('session')!)!.amount_cents).toBe(fare + tip);

    // Paying on "Stripe" brings the passenger back to the done link, which finishes the trip.
    const back = await app.inject({ method: 'GET', url: `${stripeUrl.pathname}${stripeUrl.search}` });
    expect(back.statusCode).toBe(303);
    const row = (await db.query(`SELECT payment_method, tip_cents, charged_cents, final_quote FROM trips WHERE id = $1`, [trip.id])).rows[0];
    expect(row).toMatchObject({ payment_method: 'card', tip_cents: tip, charged_cents: fare + tip });
    expect(row.final_quote.tip_cents).toBe(tip);
    const receipt = (await db.query(`SELECT payload FROM receipts WHERE trip_id = $1`, [trip.id])).rows[0].payload;
    expect(receipt.lines.find((l: { code: string }) => l.code === 'TIP').amount_cents).toBe(tip);
    expect(receipt.total_cents).toBe(fare + tip);
    const transfer = (await db.query(`SELECT amount_cents, breakdown FROM driver_transfers WHERE trip_id = $1`, [trip.id])).rows[0];
    expect(transfer.breakdown.tip_cents).toBe(tip);
    expect(transfer.amount_cents).toBeGreaterThan(tip);

    // Webhook for the same payment changes nothing; paying again or cash is refused.
    const pay = (await db.query(`SELECT * FROM payments WHERE trip_id = $1`, [trip.id])).rows[0];
    const intent = await gateway.getIntent(pay.stripe_payment_intent_id);
    const wh = await app.inject({ method: 'POST', url: '/v1/payments/webhook', payload: JSON.stringify({ id: `evt_test_hail_${trip.id}`, type: 'intent.updated', intent }),
      headers: { 'content-type': 'application/json', 'stripe-signature': 'fake' } });
    expect(wh.statusCode).toBe(200);
    expect((await db.query(`SELECT count(*)::int AS n FROM driver_transfers WHERE trip_id = $1`, [trip.id])).rows[0].n).toBe(1);
    expect((await post(`/v1/trips/${trip.id}/street-hail/cash`, {})).json().error).toBe('already_paid');
    expect((await app.inject({ method: 'GET', url: `/v1/trips/${trip.id}/street-hail`, headers: h })).json()).toMatchObject({ status: 'paid_card', tip_cents: tip });
    const paidPage = await app.inject({ method: 'GET', url: `/pay/${token}?lang=en` });
    expect(paidPage.body).toContain('Paid, thank you!');
    const mail = await form(`/pay/${token}/receipt`, { contact: 'rider@example.com', lang: 'en' });
    expect(mail.headers.location).toContain('sent=1');
    expect(emails.at(-1)).toMatchObject({ to: 'rider@example.com' });
  });

  it('switches to cash after the QR code was shown, closing the card page', async () => {
    const trip = await startHail();
    const token = (await db.query(`SELECT pay_token FROM trips WHERE id = $1`, [trip.id])).rows[0].pay_token;
    await post(`/v1/trips/${trip.id}/status`, { status: 'completed', meter: { distance_m: 2_000, wait_seconds: 0 } });
    const go = await form(`/pay/${token}/checkout`, { tip: '0' });
    const session = new URL(go.headers.location as string).searchParams.get('session')!;
    const cash = await post(`/v1/trips/${trip.id}/street-hail/cash`, {});
    expect(cash.statusCode).toBe(200);
    expect(cash.json().status).toBe('paid_cash');
    expect(gateway.checkouts.get(session)!.status).toBe('expired');
    expect((await form(`/pay/${token}/checkout`, { tip: '10' })).headers.location).toBe(`/pay/${token}?lang=fr`);
    expect((await app.inject({ method: 'GET', url: '/pay/not-a-real-token-at-all-xx' })).statusCode).toBe(404);
  });
});
