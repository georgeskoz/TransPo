/**
 * Street hails (Mr. Kozah 2026-12-21): a passenger who waves the taxi down in the street and has no
 * TransPo account.
 *
 *   POST /v1/drivers/me/street-hails            driver starts the meter where they are: a normal metered
 *                                               taxi trip, already in progress, with no customer
 *   PUT  /v1/trips/:id/street-hail/route        driver sets the destination and stops (optional; navigation only,
 *                                               the meter sets the fare)
 *   GET  /v1/trips/:id/street-hail              driver: how it is paid, the pay link and its QR code
 *   POST /v1/trips/:id/street-hail/cash         driver: the passenger paid cash after all
 *
 *   POST /v1/trips/:id/street-hail/receipt      driver: sends the receipt by email or text, once paid (cash too)
 *
 * The drop-off is the usual POST /v1/trips/:id/status (completed) with the meter reading: with
 * payment.method 'cash' the trip ends paid in cash; otherwise the fare waits on the pay page.
 *
 * The pay page, opened from the QR code on the driver's phone (no sign-in, the token is the key):
 *
 *   GET  /pay/:token            fare and receipt lines; tip choice (none, 10, 15, 20 % or other) and "Pay";
 *                               once paid: the receipt and a form to get it by email or text
 *   POST /pay/:token/checkout   opens Stripe's payment page (card, Apple Pay, Google Pay) for fare + tip
 *   GET  /pay/:token/done       back from Stripe: reads the outcome, then shows the page again
 *   POST /pay/:token/receipt    sends the receipt link by email or text
 *
 * The page is plain HTML forms (no script) under a strict Content-Security-Policy.
 */
import { randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type pg from 'pg';
import QRCode from 'qrcode';
import { z } from 'zod';
import { maxStops } from '@transpo/dispatch';
import { operatorFor, type MarketSettings, type Quote, type TariffProfile } from '@transpo/pricing';
import { requireDriver } from './auth';
import type { LiveHub } from './live/hub';
import { toLiveTrip, type Dispatcher } from './live/dispatcher';
import { trackingBaseUrl, toE164, type TextSender } from './parcels';
import { PaymentError, type PaymentsService } from './payments/service';

type Priced =
  | { error: { status: number; body: Record<string, unknown> } }
  | { chain: { id: string; code: string }[]; tariff: TariffProfile; tax: { ids: string[] }; q: Quote; market: MarketSettings };

/** Sends a receipt link by email (SendGrid); null when email is not configured. */
export interface ReceiptEmailer { send(to: string, subject: string, text: string): Promise<void> }

export function sendgridReceiptEmailer(env = process.env, fetchImpl: typeof fetch = fetch): ReceiptEmailer | null {
  const key = env.SENDGRID_API_KEY, from = env.EMAIL_FROM;
  if (!key || !from) return null;
  return {
    async send(to, subject, text) {
      const res = await fetchImpl('https://api.sendgrid.com/v3/mail/send', {
        method: 'POST',
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify({ personalizations: [{ to: [{ email: to }] }], from: { email: from, name: 'TransPo' }, subject, content: [{ type: 'text/plain', value: text }] }),
      });
      if (!res.ok) throw new Error(`sendgrid ${res.status}`);
    },
  };
}

/** Where the pay page lives: next to the parcel tracking page (https://<API_DOMAIN>/pay), or PUBLIC_PAY_BASE_URL. */
export function payBaseUrl(env = process.env): string {
  const explicit = env.PUBLIC_PAY_BASE_URL?.trim();
  if (explicit) return explicit.replace(/\/+$/, '');
  return trackingBaseUrl(env).replace(/\/track$/, '') + '/pay';
}

const TOKEN = /^[A-Za-z0-9_-]{20,64}$/;
const uuid = z.string().uuid();
const point = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) });
/** Tip choices on the pay page, % of the fare. */
export const TIP_CHOICES = [0, 10, 15, 20] as const;
/** A custom tip can't be more than this (fat-finger guard). */
const MAX_TIP_CENTS = 50_000;

export function registerStreetHail(app: FastifyInstance, deps: {
  db: pg.Pool; hub: LiveHub; dispatcher: Dispatcher; payments: PaymentsService | null;
  price: (body: unknown) => Promise<Priced>;
  texts?: TextSender | null; email?: ReceiptEmailer | null; payBase?: string;
}) {
  const { db } = deps;
  const base = () => deps.payBase ?? payBaseUrl();
  // The pay page's forms (tip, receipt contact) are plain HTML forms.
  if (!app.hasContentTypeParser('application/x-www-form-urlencoded')) {
    app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 4096 }, (_req, body, done) => {
      done(null, Object.fromEntries(new URLSearchParams(String(body))));
    });
  }

  // ------------------------------------------------------------------ driver
  app.post('/v1/drivers/me/street-hails', async (req, reply) => {
    const me = await requireDriver(req, reply, db);
    if (!me) return reply;
    const body = z.object({ pickup: point, pickup_address: z.string().trim().max(300).optional(), passengers: z.number().int().min(1).max(15).optional() }).safeParse(req.body);
    if (!body.success) return reply.status(400).send({ error: 'pickup_invalid' });
    const why = await deps.dispatcher.streetHailCheck(me.driverId, body.data.pickup);
    if (why) return reply.status(409).send({ error: why });
    // Priced like an app ride from here (tariff, taxes, TransPo's fee), with no distance yet: the meter does the rest.
    const p = await deps.price({ service_type: 'taxi', operator_type: 'taxi', pickup: body.data.pickup, dropoff: body.data.pickup, stops: [], conditions: [], tip_rate: 0, expected_wait_seconds: 0 });
    if ('error' in p) return reply.status(p.error.status).send(p.error.body);
    const token = randomBytes(18).toString('base64url');
    const at = body.data.pickup;
    const row = (await db.query(
      `INSERT INTO trips (service_type, customer_id, driver_id, jurisdiction_id, tariff_id, tax_profile_id, pickup_point, dropoff_point,
                          pickup_address, quote, distance_m, fare_cents, fees_cents, tax_breakdown, tip_cents, total_cents, platform_fee_cents,
                          operator_type, conditions, market_setting_id, operator_code, passengers, status, matched_at, started_at, dispatched_at,
                          vehicle_id, street_hail, pay_token)
       VALUES ('taxi', NULL, $1, $2, $3, $4, ST_MakePoint($5, $6)::geography, ST_MakePoint($5, $6)::geography,
               $7, $8, 0, $9, $10, $11, 0, $12, $13, 'taxi', '{}', $14, $15, $16, 'in_progress', now(), now(), now(),
               (SELECT current_vehicle_id FROM drivers WHERE id = $1), TRUE, $17)
       RETURNING id`,
      [me.driverId, p.chain[0]!.id, p.tariff.id, p.tax.ids[0], at.lng, at.lat, body.data.pickup_address ?? null, p.q,
        p.q.fare_cents, p.q.fees.reduce((a, f) => a + f.amount_cents, 0), Object.fromEntries(p.q.taxes.map((t) => [t.code, t.amount_cents])),
        p.q.total_cents, p.q.driver_payout.platform_fee_cents, p.market.id, operatorFor(p.market, 'taxi')?.code ?? null,
        body.data.passengers ?? null, token])).rows[0];
    // On a trip now: no ride offers until the drop-off, and the GPS trail is recorded for the meter check.
    await deps.hub.attachTrip(me.driverId, { id: row.id, customer_id: '', service_type: 'taxi', status: 'in_progress', pickup: at, dropoff: at });
    await deps.hub.markPickedUp(me.driverId, row.id);
    const trip = (await deps.dispatcher.trip(row.id))!;
    await deps.dispatcher.publish(trip);
    return reply.status(201).send(toLiveTrip(trip, 'driver'));
  });

  /** The driver's own street hail, or a 404 reply. */
  async function ownHail(id: string, driverId: string, reply: FastifyReply) {
    const t = (await db.query(
      `SELECT t.id, t.status, t.street_hail, t.pay_token, t.payment_method, t.charged_cents, t.tip_cents, t.cash_collected_cents, t.market_setting_id,
              ST_Y(t.pickup_point::geometry) AS pickup_lat, ST_X(t.pickup_point::geometry) AS pickup_lng,
              (SELECT brand->>'name' FROM market_settings WHERE id = t.market_setting_id) AS brand_name,
              (SELECT pickup_rules FROM market_settings WHERE id = t.market_setting_id) AS pickup_rules
         FROM trips t WHERE t.id = $1 AND t.driver_id = $2`, [id, driverId])).rows[0];
    if (!t?.street_hail) { reply.status(404).send({ error: 'trip_not_found' }); return null; }
    return t;
  }

  app.put('/v1/trips/:id/street-hail/route', async (req, reply) => {
    const me = await requireDriver(req, reply, db);
    if (!me) return reply;
    const { id } = z.object({ id: uuid }).parse(req.params);
    const body = z.object({
      dropoff: point.nullable().default(null),
      dropoff_address: z.string().trim().max(300).nullish(),
      stops: z.array(point.extend({ address: z.string().trim().max(300).nullish() })).max(5).default([]),
    }).safeParse(req.body);
    if (!body.success) return reply.status(400).send({ error: 'route_invalid' });
    const t = await ownHail(id, me.driverId, reply);
    if (!t) return reply;
    if (t.status !== 'in_progress') return reply.status(409).send({ error: 'trip_changed' });
    const max = maxStops(t.pickup_rules);
    if (body.data.stops.length > max) return reply.status(400).send({ error: 'too_many_stops', max_stops: max });
    // No destination: the drop-off point stays at the pickup (the meter still runs).
    const to = body.data.dropoff ?? { lat: t.pickup_lat, lng: t.pickup_lng };
    await db.query(
      `UPDATE trips SET dropoff_point = ST_MakePoint($2, $3)::geography, dropoff_address = $4, stops = $5 WHERE id = $1 AND status = 'in_progress'`,
      [id, to.lng, to.lat, body.data.dropoff ? body.data.dropoff_address ?? null : null,
        JSON.stringify(body.data.stops.map((x) => ({ lat: x.lat, lng: x.lng, address: x.address ?? null })))]);
    await deps.hub.attachTrip(me.driverId, { id, customer_id: '', service_type: 'taxi', status: 'in_progress', pickup: { lat: t.pickup_lat, lng: t.pickup_lng }, dropoff: to });
    const trip = (await deps.dispatcher.trip(id))!;
    await deps.dispatcher.publish(trip);
    return toLiveTrip(trip, 'driver');
  });

  /** How the street hail stands, for the driver's end-of-ride screen (polled while the passenger pays). */
  async function hailView(t: { id: string; pay_token: string }) {
    const sync = deps.payments ? await deps.payments.syncStreetHailPayment(t.id).catch(() => null) : null;
    const r = (await db.query(`SELECT status, payment_method, charged_cents, tip_cents, cash_collected_cents FROM trips WHERE id = $1`, [t.id])).rows[0];
    const url = `${base()}/${t.pay_token}`;
    const paid = r.payment_method === 'card' || r.payment_method === 'cash';
    return {
      trip_id: t.id,
      status: r.payment_method === 'card' ? 'paid_card' : r.payment_method === 'cash' ? 'paid_cash' : r.status === 'completed' ? 'awaiting_payment' : 'in_progress',
      charged_cents: r.charged_cents, tip_cents: r.payment_method === 'card' ? r.tip_cents : 0,
      cash_collected_cents: r.cash_collected_cents,
      card_available: !!deps.payments?.gatewayFor('taxi').createCheckout,
      // Before payment the code opens the pay page; after, the same page shows the receipt.
      pay_url: url,
      qr_png: await QRCode.toDataURL(url, { margin: 1, width: 360, errorCorrectionLevel: 'M' }),
      ...(paid ? { receipt_url: url } : {}),
      // What this server can send itself; the app falls back to the phone's own mail and messages.
      receipt_channels: { email: !!deps.email, sms: !!deps.texts && !deps.texts.logOnly },
      ...(sync && 'status' in sync && sync.status === 'failed' ? { last_attempt: 'declined' } : {}),
    };
  }

  app.get('/v1/trips/:id/street-hail', async (req, reply) => {
    const me = await requireDriver(req, reply, db);
    if (!me) return reply;
    const { id } = z.object({ id: uuid }).parse(req.params);
    const t = await ownHail(id, me.driverId, reply);
    if (!t) return reply;
    return hailView(t);
  });

  app.post('/v1/trips/:id/street-hail/cash', async (req, reply) => {
    const me = await requireDriver(req, reply, db);
    if (!me) return reply;
    const { id } = z.object({ id: uuid }).parse(req.params);
    const body = z.object({ collected_cents: z.number().int().min(0).max(10_000_000).optional() }).parse(req.body ?? {});
    const t = await ownHail(id, me.driverId, reply);
    if (!t) return reply;
    if (t.status !== 'completed') return reply.status(409).send({ error: 'trip_not_completed' });
    if (deps.payments) {
      try { await deps.payments.streetHailCash(id, body.collected_cents); } catch (e) {
        if (e instanceof PaymentError) return reply.status(e.status).send({ error: e.code });
        throw e;
      }
    } else {
      await db.query(`UPDATE trips SET payment_method = 'cash', cash_collected_cents = COALESCE($2, charged_cents) WHERE id = $1 AND payment_method IS NULL`, [id, body.collected_cents ?? null]);
    }
    return hailView(t);
  });

  app.post('/v1/trips/:id/street-hail/receipt', async (req, reply) => {
    const me = await requireDriver(req, reply, db);
    if (!me) return reply;
    const { id } = z.object({ id: uuid }).parse(req.params);
    const body = z.object({ contact: z.string().trim().min(3).max(200), lang: z.enum(['fr', 'en']).default('fr') }).safeParse(req.body);
    if (!body.success) return reply.status(400).send({ error: 'receipt_contact_invalid' });
    const t = await ownHail(id, me.driverId, reply);
    if (!t) return reply;
    if (!t.payment_method) return reply.status(409).send({ error: 'trip_not_paid' });
    const error = await sendReceipt({ id, pay_token: t.pay_token, brand_name: t.brand_name }, body.data.contact, body.data.lang);
    if (error) return reply.status(error === 'contact' ? 400 : 502).send({ error: error === 'contact' ? 'receipt_contact_invalid' : 'receipt_not_sent' });
    return { sent: true };
  });

  /** Sends the receipt link to an email address or a phone number; null when sent. */
  async function sendReceipt(t: { id: string; pay_token: string; brand_name: string | null }, to: string, l: 'fr' | 'en'): Promise<'contact' | 'send' | null> {
    const url = `${base()}/${t.pay_token}${l === 'en' ? '?lang=en' : ''}`;
    const text = l === 'en' ? `Your ${t.brand_name ?? 'TransPo'} taxi receipt: ${url}` : `Votre reçu de taxi ${t.brand_name ?? 'TransPo'} : ${url}`;
    try {
      if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to) && to.length <= 200) {
        if (!deps.email) throw new Error('email not configured');
        await deps.email.send(to, l === 'en' ? 'Your taxi receipt' : 'Votre reçu de taxi', text);
        await db.query(`UPDATE trips SET receipt_contact = $2 WHERE id = $1`, [t.id, { email: to }]);
      } else {
        const phone = toE164(to);
        if (!/^\+\d{10,15}$/.test(phone)) return 'contact';
        if (!deps.texts) throw new Error('texts not configured');
        await deps.texts.send({ to: phone, body: text });
        await db.query(`UPDATE trips SET receipt_contact = $2 WHERE id = $1`, [t.id, { phone }]);
      }
    } catch (e) {
      app.log.warn(e, 'street hail receipt not sent');
      return 'send';
    }
    return null;
  }

  // ------------------------------------------------------------------ the pay page (public)
  async function byToken(token: string) {
    if (!TOKEN.test(token)) return null;
    return (await db.query(
      `SELECT t.id, t.status, t.payment_method, t.charged_cents, t.tip_cents, t.pay_token, t.completed_at, t.final_quote, t.quote,
              (SELECT brand->>'name' FROM market_settings WHERE id = t.market_setting_id) AS brand_name
         FROM trips t WHERE t.pay_token = $1 AND t.street_hail`, [token])).rows[0] ?? null;
  }
  const lang = (q: unknown): 'fr' | 'en' => ((q as { lang?: string })?.lang === 'en' ? 'en' : 'fr');

  app.get('/pay/:token', async (req, reply) => {
    const { token } = req.params as { token: string };
    const l = lang(req.query);
    const t = await byToken(token);
    if (!t) return pageHeaders(reply).status(404).send(page(l, token, { kind: 'not_found' }));
    if (t.status === 'completed' && !t.payment_method && deps.payments) await deps.payments.syncStreetHailPayment(t.id).catch(() => null);
    return pageHeaders(reply).send(page(l, token, await pageState(t.id, (req.query as { sent?: string })?.sent, (req.query as { error?: string })?.error)));
  });

  async function pageState(tripId: string, sent?: string, error?: string): Promise<PageState> {
    const t = (await db.query(
      `SELECT status, payment_method, charged_cents, tip_cents, final_quote, (SELECT brand->>'name' FROM market_settings WHERE id = market_setting_id) AS brand_name
         FROM trips WHERE id = $1`, [tripId])).rows[0];
    const brand = t.brand_name ?? 'TransPo';
    if (t.status !== 'completed') return { kind: 'in_progress', brand };
    const receipt = deps.payments ? await deps.payments.receipt(tripId) : null;
    if (t.payment_method === 'card' || t.payment_method === 'cash') {
      return { kind: 'paid', brand, method: t.payment_method, total_cents: t.charged_cents, receipt, sent: sent === '1', error };
    }
    const q = t.final_quote as Quote | null;
    return {
      kind: 'pay', brand, fare_cents: t.charged_cents, error,
      lines: q ? [
        { fr: 'Taximètre', en: 'Meter', amount_cents: q.fare_cents + q.surcharges.reduce((a, x) => a + x.amount_cents, 0) },
        ...q.fees.map((f) => ({ fr: f.label, en: f.label, amount_cents: f.amount_cents })),
        ...q.taxes.filter((x) => x.amount_cents).map((x) => ({ fr: x.code === 'QST' ? 'TVQ' : x.code === 'GST' ? 'TPS' : x.code, en: x.code, amount_cents: x.amount_cents })),
      ] : [],
      card_available: !!deps.payments?.gatewayFor('taxi').createCheckout,
    };
  }

  app.post('/pay/:token/checkout', async (req, reply) => {
    const { token } = req.params as { token: string };
    const b = (req.body ?? {}) as Record<string, string>;
    const l = b.lang === 'en' ? 'en' : 'fr';
    const t = await byToken(token);
    if (!t) return reply.status(404).send({ error: 'not_found' });
    if (!deps.payments) return reply.redirect(`/pay/${token}?lang=${l}&error=unavailable`, 303);
    const fare = t.charged_cents ?? 0;
    let tip = 0;
    if (b.tip === 'custom') {
      const c = parseDollars(b.custom ?? '');
      if (c == null || c > MAX_TIP_CENTS) return reply.redirect(`/pay/${token}?lang=${l}&error=tip`, 303);
      tip = c;
    } else {
      const pct = Number(b.tip ?? 0);
      if (!TIP_CHOICES.includes(pct as never)) return reply.redirect(`/pay/${token}?lang=${l}&error=tip`, 303);
      tip = Math.round((fare * pct) / 100);
    }
    try {
      const s = await deps.payments.startStreetHailCheckout(t.id, tip, {
        success_url: `${base()}/${token}/done?lang=${l}&session={CHECKOUT_SESSION_ID}`,
        cancel_url: `${base()}/${token}?lang=${l}`,
      }, l);
      if (!s.url) return reply.redirect(`/pay/${token}?lang=${l}&error=unavailable`, 303);
      return reply.redirect(s.url, 303);
    } catch (e) {
      if (e instanceof PaymentError) return reply.redirect(`/pay/${token}?lang=${l}${e.code === 'already_paid' || e.code === 'paid_cash' ? '' : '&error=unavailable'}`, 303);
      throw e;
    }
  });

  app.get('/pay/:token/done', async (req, reply) => {
    const { token } = req.params as { token: string };
    const q = (req.query ?? {}) as Record<string, string>;
    const l = lang(q);
    const t = await byToken(token);
    if (!t) return reply.redirect(`/pay/${token}?lang=${l}`, 303);
    // Local runs with the fake gateway: its "Stripe page" is this link, which pays it.
    const g = deps.payments?.gatewayFor('taxi');
    if (q.fake_paid === '1' && q.session && g?.name === 'fake') {
      const fake = g as unknown as { completeCheckout(id: string): unknown };
      try { fake.completeCheckout(q.session); } catch { /* expired: shown as unpaid */ }
    }
    if (deps.payments) await deps.payments.syncStreetHailPayment(t.id).catch(() => null);
    return reply.redirect(`/pay/${token}?lang=${l}`, 303);
  });

  app.post('/pay/:token/receipt', async (req, reply) => {
    const { token } = req.params as { token: string };
    const b = (req.body ?? {}) as Record<string, string>;
    const l = b.lang === 'en' ? 'en' : 'fr';
    const t = await byToken(token);
    if (!t || !t.payment_method) return reply.redirect(`/pay/${token}?lang=${l}`, 303);
    const back = `/pay/${token}?lang=${l}`;
    const error = await sendReceipt(t, (b.contact ?? '').trim(), l);
    if (error) return reply.redirect(`${back}&error=${error}`, 303);
    return reply.redirect(`${back}&sent=1`, 303);
  });
}

/** "12,50" or "12.50" → 1250; null when it isn't an amount. */
export function parseDollars(text: string): number | null {
  const t = text.replace(/[\s$]/g, '').replace(',', '.');
  if (!/^\d{1,5}(\.\d{0,2})?$/.test(t)) return null;
  return Math.round(Number(t) * 100);
}

// ------------------------------------------------------------------ page
export const PAY_PAGE_CSP = [
  "default-src 'none'",
  "style-src 'unsafe-inline'",
  "img-src 'self' https: data:",
  "base-uri 'none'",
  // The tip form goes to Stripe's payment page (a redirect after the form is posted).
  "form-action 'self' https://checkout.stripe.com",
  "frame-ancestors 'none'",
].join('; ');

function pageHeaders(reply: FastifyReply) {
  return reply
    .header('content-type', 'text/html; charset=utf-8')
    .header('content-security-policy', PAY_PAGE_CSP)
    .header('cache-control', 'no-store')
    .header('referrer-policy', 'no-referrer')
    .header('x-content-type-options', 'nosniff');
}

type ReceiptView = Awaited<ReturnType<PaymentsService['receipt']>>;
type PageState =
  | { kind: 'not_found' }
  | { kind: 'in_progress'; brand: string }
  | { kind: 'pay'; brand: string; fare_cents: number; lines: { fr: string; en: string; amount_cents: number }[]; card_available: boolean; error?: string }
  | { kind: 'paid'; brand: string; method: 'card' | 'cash'; total_cents: number; receipt: ReceiptView; sent: boolean; error?: string };

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const money = (cents: number, l: 'fr' | 'en') => new Intl.NumberFormat(l === 'fr' ? 'fr-CA' : 'en-CA', { style: 'currency', currency: 'CAD' }).format(cents / 100);

const T = {
  fr: {
    title: 'Payer la course', notFound: 'Ce lien n’existe pas ou n’est plus valide.', inProgress: 'La course est en cours. Cette page affichera le montant à l’arrivée.',
    fare: 'Total au taximètre', tip: 'Pourboire', none: 'Aucun', other: 'Autre montant ($)', pay: 'Payer', payHint: 'Carte, Apple Pay ou Google Pay. Paiement sécurisé par Stripe.',
    paidCard: 'Payé, merci !', paidCash: 'Payé comptant, merci !', receipt: 'Reçu', total: 'Total', sendTitle: 'Recevoir le reçu', sendHint: 'Courriel ou numéro de cellulaire',
    send: 'Envoyer', sent: 'Reçu envoyé.', errTip: 'Montant de pourboire invalide.', errUnavailable: 'Le paiement par carte n’est pas disponible. Payez le chauffeur comptant.',
    errSend: 'Envoi impossible pour le moment.', errContact: 'Entrez un courriel ou un numéro de cellulaire valide.', other_lang: 'English', receiptNo: 'Reçu n°',
    cashOption: 'Vous pouvez aussi payer le chauffeur comptant.', supplier: 'Fournisseur', taxNumbers: 'TPS / TVQ',
  },
  en: {
    title: 'Pay for the ride', notFound: 'This link doesn’t exist or is no longer valid.', inProgress: 'The ride is under way. This page will show the amount at the end.',
    fare: 'Meter total', tip: 'Tip', none: 'None', other: 'Other amount ($)', pay: 'Pay', payHint: 'Card, Apple Pay or Google Pay. Secure payment by Stripe.',
    paidCard: 'Paid, thank you!', paidCash: 'Paid in cash, thank you!', receipt: 'Receipt', total: 'Total', sendTitle: 'Get the receipt', sendHint: 'Email or cell number',
    send: 'Send', sent: 'Receipt sent.', errTip: 'Invalid tip amount.', errUnavailable: 'Card payment isn’t available. Please pay the driver in cash.',
    errSend: 'Couldn’t send it right now.', errContact: 'Enter a valid email or cell number.', other_lang: 'Français', receiptNo: 'Receipt #',
    cashOption: 'You can also pay the driver in cash.', supplier: 'Supplier', taxNumbers: 'GST / QST',
  },
};

function page(l: 'fr' | 'en', token: string, st: PageState): string {
  const t = T[l];
  const self = `/pay/${esc(token)}`;
  const otherLang = `${self}?lang=${l === 'fr' ? 'en' : 'fr'}`;
  const brand = st.kind === 'not_found' ? 'TransPo' : st.brand;
  const err = 'error' in st && st.error ? ({ tip: t.errTip, unavailable: t.errUnavailable, send: t.errSend, contact: t.errContact } as Record<string, string>)[st.error] : null;
  let body = '';
  if (st.kind === 'not_found') body = `<p>${t.notFound}</p>`;
  else if (st.kind === 'in_progress') body = `<p>${t.inProgress}</p>`;
  else if (st.kind === 'pay') {
    const opts = TIP_CHOICES.map((p, i) => {
      const amt = Math.round((st.fare_cents * p) / 100);
      return `<label class="opt"><input type="radio" name="tip" value="${p}"${i === 0 ? ' checked' : ''}> ${p === 0 ? t.none : `${p} % <small>${money(amt, l)}</small>`}</label>`;
    }).join('');
    body = `
      <div class="big">${money(st.fare_cents, l)}</div><div class="muted">${t.fare}</div>
      <table>${st.lines.map((x) => `<tr><td>${esc(l === 'fr' ? x.fr : x.en)}</td><td class="r">${money(x.amount_cents, l)}</td></tr>`).join('')}</table>
      ${st.card_available ? `
      <form method="post" action="${self}/checkout">
        <input type="hidden" name="lang" value="${l}">
        <fieldset><legend>${t.tip}</legend>${opts}
          <label class="opt"><input type="radio" name="tip" value="custom"> ${t.other} <input name="custom" inputmode="decimal" size="6" autocomplete="off"></label>
        </fieldset>
        <button type="submit">${t.pay}</button>
        <p class="muted">${t.payHint}</p>
      </form>
      <p class="muted">${t.cashOption}</p>` : `<p>${t.errUnavailable}</p>`}`;
  } else {
    const r = st.receipt as (NonNullable<ReceiptView> & { lines?: { label_fr: string; label_en: string; amount_cents: number }[]; supplier?: { name: string | null; gst_hst_number: string | null; qst_number: string | null } }) | null;
    body = `
      <div class="ok">${st.method === 'card' ? t.paidCard : t.paidCash}</div>
      <div class="big">${money(st.total_cents, l)}</div>
      ${r ? `<h2>${t.receipt} · ${t.receiptNo}${esc(r.receipt_number)}</h2>
        <table>${(r.lines ?? []).map((x: { label_fr: string; label_en: string; amount_cents: number }) => `<tr><td>${esc(l === 'fr' ? x.label_fr : x.label_en)}</td><td class="r">${money(x.amount_cents, l)}</td></tr>`).join('')}
        <tr class="tot"><td>${t.total}</td><td class="r">${money(st.total_cents, l)}</td></tr></table>
        ${r.supplier?.name ? `<p class="muted">${t.supplier} : ${esc(r.supplier.name)}${r.supplier.gst_hst_number || r.supplier.qst_number ? ` · ${t.taxNumbers} ${esc(r.supplier.gst_hst_number ?? '—')} / ${esc(r.supplier.qst_number ?? '—')}` : ''}</p>` : ''}
        ${r.completed_at ? `<p class="muted">${esc(new Date(r.completed_at as unknown as string).toLocaleString(l === 'fr' ? 'fr-CA' : 'en-CA', { timeZone: 'America/Toronto' }))}</p>` : ''}` : ''}
      ${st.sent ? `<p class="ok">${t.sent}</p>` : `
      <form method="post" action="${self}/receipt">
        <input type="hidden" name="lang" value="${l}">
        <label>${t.sendTitle}<br><input name="contact" placeholder="${t.sendHint}" autocomplete="email" size="28"></label>
        <button type="submit">${t.send}</button>
      </form>`}`;
  }
  return `<!doctype html><html lang="${l}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>${esc(brand)} · ${t.title}</title>
<style>
body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;margin:0;background:#F1F5F9;color:#0C162F}
main{max-width:440px;margin:0 auto;padding:20px}header{display:flex;justify-content:space-between;align-items:center;margin-bottom:12px}
.card{background:#fff;border-radius:16px;padding:20px;box-shadow:0 1px 3px #0002}.big{font-size:44px;font-weight:800;text-align:center}
.muted{color:#64748B;font-size:14px;text-align:center}table{width:100%;border-collapse:collapse;margin:12px 0}td{padding:6px 0;border-bottom:1px solid #E2E8F0}
.r{text-align:right}.tot td{font-weight:800}fieldset{border:0;padding:0;margin:16px 0}legend{font-weight:700;margin-bottom:8px}
.opt{display:block;padding:12px;border:1.5px solid #CBD5E1;border-radius:12px;margin-bottom:8px;font-size:17px}
button{width:100%;padding:16px;border:0;border-radius:12px;background:#0C162F;color:#fff;font-size:18px;font-weight:800;margin-top:8px}
input[name=contact],input[name=custom]{padding:10px;border:1px solid #CBD5E1;border-radius:8px;font-size:16px}input[name=contact]{width:100%;box-sizing:border-box;margin:6px 0}
.ok{color:#15803D;font-weight:800;text-align:center;font-size:20px}.err{background:#FEE2E2;color:#991B1B;padding:10px;border-radius:10px;margin-bottom:12px}
a{color:#2563EB}h2{font-size:16px;margin-top:20px}footer{text-align:center;color:#94A3B8;font-size:12px;margin-top:16px}
</style></head><body><main>
<header><strong>${esc(brand)}</strong><a href="${otherLang}">${t.other_lang}</a></header>
<div class="card">${err ? `<div class="err">${esc(err)}</div>` : ''}${body}</div>
<footer>${brand !== 'TransPo' ? (l === 'fr' ? 'Propulsé par TransPo' : 'Powered by TransPo') : 'TransPo'}</footer>
</main></body></html>`;
}
