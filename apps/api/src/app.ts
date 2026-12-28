import { logDriverEvent } from './driver-events';
import { driverRatingSql, registerRatings, summary as ratingSummary } from './ratings';
import { registerRideRecords } from './ride-records';
import { registerDriverEarnings } from './driver-earnings';
import { DriverPhotos, registerDriverPhoto } from './driver-photo';
import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import pg from 'pg';
import { z } from 'zod';
import { registerScheduled } from './scheduled';
import { blendTariff, expressSurcharge, feeRuleFor, mergeTaxRules, poweredByLine, type MarketSettings, meterByPeriod, meterEstimateRange, meterHoldCents, partsByTime, periodKeyAt, quote, selectTariff, tariffAt, withDispatchCharge, type TariffProfile } from '@transpo/pricing';
import { MAX_SEATS, MAX_STOPS_LIMIT, maxStops, maxTaxis, dispatchAt, scheduleError, schedulingRules, suggestPickup, availableCouriers, taxiLicensingFromEnv, taxiPermitRules, type LatLng } from '@transpo/dispatch';
import { demandSurge, parcelTier, MAX_PARCEL_KG, type DemandSnapshot } from '@transpo/pricing';
import { checkTrackingBaseUrl, registerParcels, textSenderFromEnv, type TextSender } from './parcels';
import { registerTrackingPage } from './tracking-page';
import { Repo } from './repo';
import { bundledSchema } from './schemas';
import { registerV2 } from './routes';
import { closePauses, registerLive, type LiveOptions } from './live/routes';
import { registerStreetHail, sendgridReceiptEmailer, type ReceiptEmailer } from './street-hail';
import { kvFromEnv } from './live/kv';
import { LIVE_PREFIX } from './live/hub';
import { registerConsents } from './consents';
import { registerContactChange } from './contact-change';
import { authOptionsFromEnv, registerAuth, isSuperAdmin, requireDriver, requireRole, type AuthOptions } from './auth';
import { registerDocuments } from './documents';
import { geoOptionsFromEnv, registerGeo, type GeoOptions } from './geo';
import { opsOptionsFromEnv, registerOps, type OpsOptions } from './ops';
import { registerSupport } from './support';
import { registerAdminPeople } from './admin-people';
import { registerAdminLive } from './admin-live';
import { registerPayoutsReport } from './payouts-report';
import { registerAccounting } from './accounting';
import { registerBusiness } from './business';
import { registerPromos } from './promos';
import { registerAdminDispatch } from './admin-dispatch';
import { purgeExpiredAccounts, registerAccountDeletion, retryPendingExternal } from './account-deletion';
import { storeFromEnv, type ObjectStore } from './storage';
import { PaymentsService, type MeterReading, type PaymentsConfig, type TripRow as PaymentTripRow } from './payments/service';
import { paymentsConfigFromEnv, platformFeeRate } from './payments/config';
import type { StripeAccountKey } from './payments/gateway';
import { paymentErrorResponse, registerPayments } from './payments/routes';
import { Notifier, pushSenderFromEnv, type PushSender } from './push';
import { RoutingUnavailableError, routeThrough, routingFromEnv, type RouteProvider } from './routing';
import type { EtaProvider } from '@transpo/dispatch';
import { QcBilling, qcBillingConfigFromEnv, type QcBillingConfig } from './quebec/billing';
import { QuebecReports } from './quebec/reports';
import { registerQuebec } from './quebec/routes';
import { registerMarkets } from './markets';
import { Inspections, expireInspections, registerInspections } from './inspections';

export { roughRoute, type RouteProvider } from './routing';

const point = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) });

const QuoteBody = z.object({
  service_type: z.enum(['taxi', 'parcel']),
  /** Taxi trips are always metered taxis ('taxi'); 'ptc' (upfront app price) is no longer offered for taxis. */
  operator_type: z.enum(['taxi', 'ptc']).default('taxi'),
  pickup: point,
  dropoff: point,
  /** Taxi stops between pickup and drop-off, in order (market limit: pickup_rules.max_stops). */
  stops: z.array(point.extend({ address: z.string().max(300).optional() })).max(MAX_STOPS_LIMIT).default([]),
  requested_at: z.string().datetime().optional(),
  conditions: z.array(z.string()).default([]),
  tip_rate: z.number().min(0).max(1).default(0),
  /** Expected traffic/wait minutes on top of the route. */
  expected_wait_seconds: z.number().int().min(0).default(0),
  /** Parcels: size and weight set the tier; express goes ahead of the courier's other parcels. */
  parcel: z.object({
    size: z.enum(['small', 'medium', 'large']),
    weight_kg: z.number().positive().max(MAX_PARCEL_KG),
    is_express: z.boolean().default(false),
  }).optional(),
});

const ModeBody = z.object({ mode: z.enum(['offline', 'taxi', 'parcel', 'both']) });
/** Passenger seats of the driver's vehicle; null = standard car (4). */
const SeatsBody = z.object({ passenger_seats: z.number().int().min(1).max(MAX_SEATS).nullable() });

const OnboardingQuery = z.object({
  lat: z.coerce.number(),
  lng: z.coerce.number(),
  class: z.enum(['taxi_and_delivery', 'delivery_only']),
});

export { QuoteBody };

/** Taxi trips are metered taxis whatever the app asks for; parcels keep the requested type. */
export function operatorFor(b: { service_type: 'taxi' | 'parcel'; operator_type?: 'taxi' | 'ptc' }): 'taxi' | 'ptc' {
  return b.service_type === 'taxi' ? 'taxi' : (b.operator_type ?? 'ptc');
}

export interface BuildOptions {
  db: pg.Pool; routes?: RouteProvider;
  /** Road ETAs for dispatch ranking. Default: the routing provider's matrix when it has one, else straight line. */
  eta?: EtaProvider;
  store?: ObjectStore; logger?: boolean; auth?: AuthOptions; live?: LiveOptions; push?: PushSender | null;
  /** null = payments off. Default: from the environment (PAYMENTS_PROVIDER, STRIPE_*). */
  payments?: Omit<PaymentsConfig, 'log'> | null;
  /**
   * Forces one platform fee rate (fraction of the pre-tax fare, no flat amount) in every market (tests).
   * Default: each market's own fee (market_settings), and PLATFORM_FEE_RATE where a place has none.
   */
  platformFeeRate?: number;
  /** Revenu Québec mandatory billing. Default: from the environment (QC_BILLING_PROVIDER...). */
  quebec?: QcBillingConfig;
  /**
   * Jurisdiction codes where taxi pickups are switched off (for example CA-ON-OTTAWA until the
   * Ottawa broker licence is in place). Parcels and drop-offs there are not affected.
   * Default: TAXI_CLOSED_AREAS, comma-separated. Tests may change the array in place.
   */
  taxiClosedAreas?: string[];
  /**
   * Riders need a confirmed email before booking (receipts, account recovery). Default: on, except
   * under NODE_ENV=test; REQUIRE_RIDER_EMAIL=off switches it off.
   */
  requireRiderEmail?: boolean;
  /** Maps for the apps (/v1/geo/*). Default: from the environment (GEO_PROVIDER, GOOGLE_MAPS_API_KEY). */
  geo?: GeoOptions;
  /** Operations checks (/health/ops). Default: from the environment (OPS_TOKEN). */
  ops?: OpsOptions;
  texts?: TextSender;
  /** Street hail receipts by email (tests pass a fake; default SendGrid when configured). */
  receiptEmailer?: ReceiptEmailer | null;
  /** Public address of the pay page (default PUBLIC_PAY_BASE_URL, or https://<API_DOMAIN>/pay). */
  payBase?: string;
  /** Override demand measurement (tests). */
  demand?: (pickup: LatLng) => Promise<DemandSnapshot>;
}

export function buildApp(opts: BuildOptions): FastifyInstance & { live: ReturnType<typeof registerLive>; payments: PaymentsService | null; scheduled: ReturnType<typeof registerScheduled> } {
  const app = Fastify({ logger: opts.logger ?? false, trustProxy: process.env.TRUST_PROXY === '1' });
  const repo = new Repo(opts.db);
  const routing = opts.routes ? null : routingFromEnv(process.env, (m, e) => app.log.warn(e ?? {}, m));
  const routes = opts.routes ?? routing!.routes;
  const eta = opts.eta ?? routing?.eta;
  const store = opts.store ?? storeFromEnv();
  const defaultFeeRate = opts.platformFeeRate ?? platformFeeRate();

  // CORS for the web builds of the apps and the admin portal. CORS_ORIGIN: comma-separated
  // origins (e.g. https://admin.transpo.ca). Required in production; '*' only in development.
  const origins = corsOrigins(process.env);
  checkTrackingBaseUrl(process.env);
  app.addHook('onRequest', async (req, reply) => {
    const origin = req.headers.origin;
    if (origins === '*') reply.header('access-control-allow-origin', '*');
    else if (origin && origins.includes(origin)) reply.header('access-control-allow-origin', origin).header('vary', 'origin');
    reply.header('access-control-allow-headers', 'content-type, authorization');
    reply.header('access-control-allow-methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    if (req.method === 'OPTIONS') return reply.status(204).send();
  });

  app.setErrorHandler((err, _req, reply) => {
    const pay = paymentErrorResponse(err);
    if (pay) return reply.status(pay.status).send(pay.body);
    if (err instanceof RoutingUnavailableError) {
      app.log.error(err);
      return reply.status(503).send({ error: 'routing_unavailable' });
    }
    if (err instanceof z.ZodError) return reply.status(400).send({ error: 'invalid_request', issues: err.issues });
    app.log.error(err);
    return reply.status(500).send({ error: 'internal_error' });
  });

  // Live dispatch state: Redis when REDIS_URL is set (any number of API instances), else in memory (one instance).
  const kv = opts.live?.kv ?? kvFromEnv(process.env, (e) => app.log.error(e, 'redis'));
  if (process.env.NODE_ENV === 'production' && !kv.shared) app.log.warn('REDIS_URL not set: live dispatch is in memory, run exactly one API instance');
  // Tests share one Redis and run in parallel: each app gets its own namespace.
  const livePrefix = opts.live?.prefix ?? (process.env.NODE_ENV === 'test' ? `tp:test:${randomUUID()}:` : LIVE_PREFIX);
  /** Run a background job on one instance only: the first to take the lease runs it. */
  const once = async (job: string, everyMs: number, fn: () => Promise<unknown>) => {
    if (await kv.set(`${livePrefix}job:${job}`, '1', { nx: true, px: Math.max(1000, everyMs - 5_000) })) await fn();
  };

  /** Liveness: the process answers. */
  app.get('/health', async () => ({ ok: true }));
  /** Readiness: the database answers too. Point the load balancer / uptime monitor here. */
  app.get('/health/ready', async (_req, reply) => {
    try {
      await opts.db.query('SELECT 1');
    } catch {
      return reply.status(503).send({ ok: false, error: 'database_unreachable' });
    }
    try {
      await kv.get(`${livePrefix}ping`);
    } catch {
      return reply.status(503).send({ ok: false, error: 'redis_unreachable' });
    }
    return { ok: true, routing: routing?.name ?? 'custom', live: kv.shared ? 'redis' : 'memory' };
  });

  const auth = registerAuth(app, opts.db, opts.auth ?? authOptionsFromEnv(process.env, (m) => app.log.info(m)));
  registerGeo(app, opts.geo ?? geoOptionsFromEnv(process.env));
  registerTrackingPage(app);
  const ops = registerOps(app, opts.db, opts.ops ?? opsOptionsFromEnv(process.env));

  // ---------------------------------------------------------------- quotes
  type QuoteInput = z.infer<typeof QuoteBody>;
  const taxiClosedAreas = opts.taxiClosedAreas ?? taxiClosedAreasFromEnv(process.env);
  const taxiLicensing = opts.live?.licensing ?? taxiLicensingFromEnv(process.env);
  /**
   * A closed area has no local taxi service, but a booked trip from there back across the border
   * stays open where TAXI_RETURN_PICKUP allows return pickups and the drop-off side is open.
   */
  async function returnPickupOpen(pickupChain: { code: string }[], dropoff: { lat: number; lng: number }) {
    const dc = await repo.jurisdictionChain(dropoff.lat, dropoff.lng);
    if (dc.some((c) => taxiClosedAreas.includes(c.code))) return false;
    return !!taxiPermitRules(pickupChain.map((c) => c.code), dc.map((c) => c.code), taxiLicensing)?.alternatives.length;
  }
  /** How many stops a rider may add in this market (pickup_rules.max_stops). */
  async function stopLimit(marketId: string | null | undefined) {
    return maxStops(await pickupRulesRaw(marketId));
  }
  async function pickupRulesRaw(marketId: string | null | undefined) {
    if (!marketId) return null;
    return (await opts.db.query(`SELECT pickup_rules FROM market_settings WHERE id = $1`, [marketId])).rows[0]?.pickup_rules ?? null;
  }
  /** Resolves jurisdiction, tariff and taxes for a trip and prices it. */
  async function price(body: QuoteInput) {
    const at = body.requested_at ? new Date(body.requested_at) : new Date();
    const chain = await repo.jurisdictionChain(body.pickup.lat, body.pickup.lng);
    if (chain.length === 0) return { error: { status: 422, body: { error: 'outside_service_area' } } } as const;
    if (body.service_type === 'taxi' && chain.some((c) => taxiClosedAreas.includes(c.code)) && !(await returnPickupOpen(chain, body.dropoff))) {
      return { error: { status: 422, body: { error: 'taxi_area_unavailable', detail: 'Taxi pas encore offert dans cette ville. / Taxi rides from this city are not offered yet.' } } } as const;
    }
    const [tariffs, tax] = await Promise.all([repo.tariffsForChain(chain, at), repo.taxRulesForChain(chain, at)]);
    let tariff;
    try {
      tariff = selectTariff(tariffs, body.service_type, at, chain[0]!.timezone);
    } catch (e) {
      return { error: { status: 422, body: { error: 'service_not_available', detail: (e as Error).message } } } as const;
    }
    const tier = body.service_type === 'parcel' && body.parcel ? parcelTier(body.parcel) : null;
    // Brand, operator and TransPo's fee for this place (Pro Taxi in Quebec, TransPo elsewhere).
    const market = await repo.marketForChain(chain, at, defaultFeeRate);
    if (body.stops.length) {
      if (body.service_type !== 'taxi') return { error: { status: 400, body: { error: 'stops_taxi_only' } } } as const;
      const max = await stopLimit(market.id);
      if (body.stops.length > max) return { error: { status: 400, body: { error: 'too_many_stops', max_stops: max } } } as const;
    }
    const fee = opts.platformFeeRate !== undefined ? { rate: opts.platformFeeRate, flat_cents: 0 } : feeRuleFor(market, body.service_type);
    // Express parcels: the market's percentage on the pre-tax price (30 % by default), unless the tariff prices it itself.
    const express = body.service_type === 'parcel' ? expressSurcharge(market) : null;
    if (express && !tariff.surcharges.some((x) => x.applies_when === express.applies_when)) {
      tariff = { ...tariff, surcharges: [...tariff.surcharges, express] };
    }
    // Deliveries are priced on demand near the pickup; taxis never are.
    const [r, surge] = await Promise.all([
      routeThrough(routes, [body.pickup, ...body.stops, body.dropoff]),
      body.service_type === 'parcel' ? demand(body.pickup).then(demandSurge) : Promise.resolve(1),
    ]);
    const q = quote(tariff, mergeTaxRules(tax.rules), {
      service_type: body.service_type,
      operator_type: operatorFor(body),
      distance_m: r.distance_m,
      wait_seconds: body.expected_wait_seconds,
      // Tier conditions are derived from the parcel only; a client can't switch them on or off.
      conditions: [...body.conditions.filter((c) => !c.startsWith('parcel_')), ...(tier?.conditions ?? [])],
      // Taxi tips are chosen after the ride, on the final meter fare (POST /v1/trips/:id/tip), never at booking.
      tip_rate: body.service_type === 'taxi' ? 0 : body.tip_rate,
      surge_multiplier: surge,
      platform_fee_rate: fee.rate,
      platform_fee_flat_cents: fee.flat_cents,
    });
    return { chain, tariff, tax, route: r, q, tier, market } as const;
  }

  // ---------------------------------------------------------------- payments
  const payCfg = opts.payments === undefined ? paymentsConfigFromEnv() : opts.payments;
  /** Re-prices a finished trip with the tariff and tax rules it was booked under, for the meter actually driven. */
  /** The taxi tariffs a ride can run under (same jurisdiction, every period), and its time zone. */
  async function meterTariffs(tariffId: string, chain: Awaited<ReturnType<Repo['jurisdictionChain']>>, at: Date) {
    const booked = (await repo.tariffById(tariffId))!;
    const levels = await repo.tariffsForChain(chain, at);
    // The jurisdiction level the booked tariff belongs to (by id, or by the same window if it has a newer version).
    const level = (levels.find((l) => l.some((x) => x.id === booked.id)) ?? levels.find((l) => levelHas(l, booked)) ?? [])
      .filter((x) => x.service_type === 'taxi');
    return { booked, tariffs: level.length ? level : [booked], timeZone: chain[0]?.timezone ?? 'America/Toronto' };
  }
  const levelHas = (l: TariffProfile[], b: TariffProfile) => l.some((x) => x.window_start === b.window_start && x.window_end === b.window_end && x.service_type === b.service_type);

  /**
   * The tariff a taxi meter is priced with. Like a taximeter, the ride keeps the base fare of the
   * period it started in, and each stretch is charged at the rate in force when it was driven
   * (CTQ night rate from 23:00): the per-km and per-minute rates are weighted by the GPS trail.
   */
  async function meterTariff(tripId: string, t: { tariff_id: string; requested_at: Date; started_at: Date | null; completed_at: Date | null; meter_pauses?: unknown }, chain: Awaited<ReturnType<Repo['jurisdictionChain']>>) {
    const startedAt = new Date(t.started_at ?? t.requested_at);
    const { booked, tariffs, timeZone } = await meterTariffs(t.tariff_id, chain, startedAt);
    if (tariffs.length < 2) return booked;
    const start = tariffAt(tariffs, startedAt, timeZone) ?? booked;
    const ended = new Date(t.completed_at ?? Date.now()).getTime();
    const trail = (await opts.db.query(
      `SELECT ST_Y(point::geometry) AS lat, ST_X(point::geometry) AS lng, extract(epoch FROM recorded_at) * 1000 AS at, accuracy_m
         FROM trip_locations WHERE trip_id = $1 AND recorded_at >= $2 ORDER BY recorded_at`, [tripId, startedAt])).rows
      .map((r) => ({ lat: r.lat, lng: r.lng, at: Number(r.at), accuracy_m: r.accuracy_m }));
    let parts = meterByPeriod(trail, startedAt.getTime(), periodKeyAt(tariffs, timeZone, start), closePauses(t.meter_pauses, ended));
    if (!Object.values(parts).some((p) => p.distance_m + p.wait_seconds > 0)) parts = partsByTime(tariffs, timeZone, start, startedAt.getTime(), ended);
    return blendTariff(start, parts, (id) => tariffs.find((x) => x.id === id));
  }

  async function outOfCityCents(marketId: string | null): Promise<number | null> {
    if (!marketId) return null;
    const v = (await opts.db.query(`SELECT (dispatch->>'out_of_city_cents')::int AS c FROM market_settings WHERE id = $1`, [marketId])).rows[0]?.c;
    return Number.isInteger(v) && v > 0 ? v : null;
  }
  async function tripPricing(trip: PaymentTripRow, meter: MeterReading | null) {
    const t = (await opts.db.query(
      `SELECT t.tariff_id, t.operator_type, t.conditions, t.requested_at, t.started_at, t.completed_at, t.dispatch_charge, t.meter_pauses,
              ST_Y(t.pickup_point::geometry) AS lat, ST_X(t.pickup_point::geometry) AS lng
         FROM trips t WHERE t.id = $1`, [trip.id])).rows[0];
    const chain = await repo.jurisdictionChain(t.lat, t.lng);
    const tax = mergeTaxRules((await repo.taxRulesForChain(chain, t.requested_at)).rules);
    if (!meter) return { rules: tax, metered: null };
    const base = trip.service_type === 'taxi'
      ? await meterTariff(trip.id, t, chain)
      : (await repo.tariffById(t.tariff_id))!;
    // Out-of-city dispatch charge set at matching (market Paramètres): one more line on the meter.
    const { tariff, conditions } = trip.service_type === 'taxi'
      ? withDispatchCharge(base, t.conditions ?? [], t.dispatch_charge)
      : { tariff: base, conditions: t.conditions };
    const metered = quote(tariff, tax, {
      service_type: trip.service_type, operator_type: t.operator_type, distance_m: meter.distance_m, wait_seconds: meter.wait_seconds,
      conditions,
      // The fee rule the trip was booked with (older trips only stored the amount: derive the rate).
      platform_fee_rate: trip.quote.driver_payout.platform_fee_rate
        ?? (trip.quote.fare_cents ? trip.quote.driver_payout.platform_fee_cents / trip.quote.fare_cents : 0),
      platform_fee_flat_cents: trip.quote.driver_payout.platform_fee_flat_cents ?? 0,
    });
    return { rules: tax, metered };
  }
  // Quebec: Revenu Québec transactions for every invoice and credit note of a Quebec ride.
  const qcBilling = new QcBilling(opts.db, opts.quebec ?? qcBillingConfigFromEnv(), (m, x) => app.log.warn(x ?? {}, m));
  const payments = payCfg ? new PaymentsService(opts.db, {
    ...payCfg,
    log: (m, x) => app.log.warn(x ?? {}, m),
    afterReceipt: async (id) => { await qcBilling.recordInvoice(id); },
    afterRefund: async (id, refundId) => { await qcBilling.recordCreditNote(id, refundId); },
    receiptExtras: (id) => qcBilling.receiptExtras(id),
    marketFor: (id) => repo.marketById(id),
    marketForDriver: async (driverId) => {
      const j = (await opts.db.query(`SELECT j.code FROM drivers d JOIN jurisdictions j ON j.id = d.home_jurisdiction_id WHERE d.id = $1`, [driverId])).rows[0];
      return j ? repo.marketForChain(await repo.chainForCode(j.code), new Date(), defaultFeeRate) : null;
    },
  }, tripPricing) : null;
  // MEV-WEB unreachable: transactions wait and are retried (Revenu Québec allows 48 hours).
  ops.beats.expect('quebec_billing_retry', 5 * 60_000);
  // A run skipped because another API instance holds the job counts as done: that instance ran it.
  const qcTimer = setInterval(() => {
    once('qc-billing-retry', 5 * 60_000, () => qcBilling.retryPending())
      .then(() => ops.beats.ok('quebec_billing_retry'))
      .catch((e) => { ops.beats.failed('quebec_billing_retry', e); app.log.error(e, 'qc billing retry'); });
  }, 5 * 60_000);
  qcTimer.unref();
  app.addHook('onClose', async () => clearInterval(qcTimer));

  /**
   * What the rider app shows at the top: the market's brand (Pro Taxi in Quebec, with "Powered by
   * TransPo") or TransPo. Public: the app needs it before sign-in. ?lat=&lng= or ?market=CA-QC.
   */
  app.get('/v1/brand', async (req) => {
    const q = z.object({ lat: z.coerce.number().min(-90).max(90).optional(), lng: z.coerce.number().min(-180).max(180).optional(), market: z.string().max(40).optional() }).parse(req.query);
    const chain = q.lat !== undefined && q.lng !== undefined ? await repo.jurisdictionChain(q.lat, q.lng)
      : q.market ? await repo.chainForCode(q.market) : [];
    const m = await repo.marketForChain(chain, new Date(), defaultFeeRate);
    // max_stops: how many stops the rider app lets a taxi rider add here; max_taxis: taxis in one order.
    const rules = await pickupRulesRaw(m.id);
    return { ...publicBrand(m), max_stops: maxStops(rules), max_taxis: maxTaxis(rules) };
  });

  /** Where taxi pickups are switched off (TAXI_CLOSED_AREAS): the driver app locks its meter there. */
  app.get('/v1/taxi/closed-areas', async () => ({ closed: taxiClosedAreas }));

  app.post('/v1/quotes', async (req, reply) => {
    const body = QuoteBody.parse(req.body);
    const p = await price(body);
    if ('error' in p && p.error) return reply.status(p.error.status).send(p.error.body);
    const outOfCity = body.service_type === 'taxi' ? await outOfCityCents(p.market.id) : null;
    return {
      jurisdiction: p.chain.map((c) => c.code), route: p.route, estimate: p.q, tax_profile_ids: p.tax.ids,
      brand: publicBrand(p.market),
      // Taxis pay the meter: riders see the low end of the range as the estimate, and the card hold leaves room above it.
      pricing: body.service_type === 'taxi'
        ? { basis: 'meter', range: meterEstimateRange(p.q), hold_cents: meterHoldCents(p.q) }
        : { basis: 'upfront', hold_cents: p.q.total_cents },
      // Taxis: the market's out-of-city dispatch charge, when set, shown as "may apply" (known once matched).
      ...(outOfCity ? { out_of_city_charge_cents: outOfCity } : {}),
      ...(p.tier ? { parcel_tier: { tier: p.tier.tier, heavy: p.tier.heavy, upgraded: p.tier.upgraded } } : {}),
      // Booking for later: the pickup time (from "arrive by": trip time + margin) and whether it can be booked.
      ...(body.service_type === 'taxi' ? await scheduleQuote(req.body, p.market.id ?? null, p.route.duration_s) : {}),
    };
  });

  async function scheduleQuote(raw: unknown, marketId: string | null, durationS: number) {
    const w = z.object({ scheduled_for: z.string().datetime({ offset: true }).optional(), arrive_by: z.string().datetime({ offset: true }).optional() }).safeParse(raw);
    if (!w.success || (!w.data.scheduled_for && !w.data.arrive_by)) return {};
    const rules = schedulingRules((await opts.db.query(`SELECT scheduling FROM market_settings WHERE id = $1`, [marketId])).rows[0]?.scheduling);
    const pickup = w.data.scheduled_for ? new Date(w.data.scheduled_for) : suggestPickup(new Date(w.data.arrive_by!), durationS, rules);
    return {
      schedule: {
        pickup_at: pickup.toISOString(), arrive_by: w.data.scheduled_for ? null : w.data.arrive_by!, trip_min: Math.round(durationS / 60),
        buffer_min: w.data.scheduled_for ? null : rules.arrive_buffer_min, offers_at: dispatchAt(pickup, rules).toISOString(),
        min_ahead_min: rules.min_ahead_min, max_days: rules.max_days, error: scheduleError(pickup, new Date(), rules),
      },
    };
  }

  /** Waiting parcel requests and free couriers within ~3.5 km of a pickup. */
  async function measureDemand(at: LatLng): Promise<DemandSnapshot> {
    const [{ rows }, available] = await Promise.all([
      opts.db.query(
        `SELECT count(*)::int AS n FROM trips
          WHERE status = 'requested' AND service_type = 'parcel' AND scheduled_for IS NULL
            AND requested_at > now() - interval '30 minutes'
            AND ST_DWithin(pickup_point, ST_MakePoint($1, $2)::geography, 3500)`, [at.lng, at.lat]),
      availableCouriers(live.hub.store, at),
    ]);
    return { open_requests: rows[0].n, available_couriers: available };
  }
  const demand = opts.demand ?? measureDemand;

  // Push notifications: PUSH_PROVIDER=expo|log|off (see push.ts). Tests pass a MemoryPushSender.
  const pushSender = opts.push !== undefined ? opts.push : pushSenderFromEnv(process.env, (m) => app.log.info(m));
  const notifier = pushSender ? new Notifier(opts.db, pushSender, (m, e) => app.log.error(e, m)) : null;
  if (notifier && pushSender?.receipts) {
    const timer = setInterval(() => { notifier.checkReceipts().catch((e) => app.log.error(e, 'push receipts')); }, 15 * 60_000);
    timer.unref();
    app.addHook('onClose', async () => clearInterval(timer));
  }
  const release = (id: string) => { payments?.releaseTrip(id).catch((e) => app.log.error(e)); };
  const texts = opts.texts ?? textSenderFromEnv(process.env, (m) => app.log.info(m));
  const photos = new DriverPhotos(store);
  const live = registerLive(app, { db: opts.db, repo, store, options: { eta, photos, ...opts.live, licensing: taxiLicensing, kv, prefix: livePrefix, onUnfulfilled: release }, notifier, payments, texts });
  app.addHook('onClose', async () => { await live.hub.close(); if (!opts.live?.kv) await kv.close(); });
  const bookingPrice = async (b: unknown) => {
    const body = QuoteBody.parse(b);
    const p = await price(body);
    // Quebec rides need Revenu Québec billing: production refuses to book them until it is in place.
    if (!('error' in p && p.error) && body.service_type === 'taxi' && !qcBilling.ridesEnabled && p.chain.some((c) => c.code === 'CA-QC')) {
      return { error: { status: 422, body: { error: 'quebec_rides_unavailable', detail: 'Rides from Quebec open once Revenu Québec billing is certified.' } } } as const;
    }
    return p;
  };
  const v2 = registerV2(app, {
    db: opts.db, repo, store, photos, texts, payments, onTripCreated: (id) => live.dispatcher.start(id),
    requireRiderEmail: opts.requireRiderEmail ?? (process.env.NODE_ENV !== 'test' && process.env.REQUIRE_RIDER_EMAIL !== 'off'),
    price: bookingPrice,
  });
  // Street hails: passengers with no account, metered from the driver app, paid cash or on the pay page.
  registerStreetHail(app, {
    db: opts.db, hub: live.hub, dispatcher: live.dispatcher, payments, texts,
    email: opts.receiptEmailer !== undefined ? opts.receiptEmailer : sendgridReceiptEmailer(),
    payBase: opts.payBase,
    price: async (b) => {
      const p = await bookingPrice(b);
      return 'error' in p && p.error ? { error: p.error } : p as Exclude<typeof p, { error: unknown }>;
    },
  });
  registerQuebec(app, { db: opts.db, billing: qcBilling, reports: new QuebecReports(opts.db, quebecReportOptions(process.env)) });
  registerMarkets(app, {
    db: opts.db, defaultFeeRate,
    // What applies when a market has no GST/QST mode set (the environment, as before the setting existed).
    taxDefaults: payCfg ? { quebec: payCfg.quebecTaxRemitter ?? 'driver', other: payCfg.taxRemitter } : { quebec: 'driver', other: 'driver' },
  });
  registerPayments(app, { db: opts.db, payments, onAuthorized: (id) => live.dispatcher.start(id) });
  registerParcels(app, { db: opts.db, store, hub: live.hub, dispatcher: live.dispatcher });

  // Driver app meter: the tariff and tax rules this taxi trip was booked under, so the phone
  // shows exactly what the API will charge for the distance and waiting it measures.
  app.get('/v1/trips/:id/meter', async (req, reply) => {
    const me = await requireDriver(req, reply, opts.db);
    if (!me) return reply;
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const t = (await opts.db.query(
      `SELECT t.id, t.service_type, t.tariff_id, t.operator_type, t.conditions, t.requested_at, t.started_at, t.quote,
              ST_Y(t.pickup_point::geometry) AS lat, ST_X(t.pickup_point::geometry) AS lng
         FROM trips t WHERE t.id = $1 AND t.driver_id = $2`, [id, me.driverId])).rows[0];
    if (!t) return reply.status(404).send({ error: 'trip_not_found' });
    if (t.service_type !== 'taxi') return reply.status(409).send({ error: 'not_metered' });
    const chain = await repo.jurisdictionChain(t.lat, t.lng);
    const periods = await meterTariffs(t.tariff_id, chain, new Date(t.started_at ?? t.requested_at));
    return {
      trip_id: t.id,
      tariff: await repo.tariffById(t.tariff_id),
      // Every period's rates (e.g. CTQ day and night) and the local time zone, so the meter can
      // switch rates mid-ride exactly as the API prices it (blendTariff in @transpo/pricing).
      tariffs: periods.tariffs,
      time_zone: periods.timeZone,
      tax_rules: mergeTaxRules((await repo.taxRulesForChain(chain, t.requested_at)).rules),
      operator_type: t.operator_type,
      conditions: t.conditions,
      tip_cents: t.quote?.tip_cents ?? 0,
      started_at: t.started_at,
    };
  });

  registerDocuments(app, { db: opts.db, store });
  registerSupport(app, { db: opts.db, store });
  registerDriverPhoto(app, { db: opts.db, store, photos });
  registerRideRecords(app, { db: opts.db });
  registerDriverEarnings(app, { db: opts.db });
  registerAdminPeople(app, { db: opts.db, photos, onDriverChanged: async (id) => { await live.dispatcher.refreshDriver(id); } });
  registerRatings(app, { db: opts.db });
  registerAdminLive(app, { db: opts.db, hub: live.hub });
  registerPayoutsReport(app, { db: opts.db, accounts: () => payments?.accountInfo() ?? [] });
  registerAccounting(app, {
    db: opts.db, payments: () => payments,
    defaultRemitter: (market) => payments?.remitterForCode(market) ?? 'driver',
  });
  registerAdminDispatch(app, { db: opts.db, hub: live.hub, dispatcher: live.dispatcher, payments });
  registerBusiness(app, { db: opts.db });
  registerPromos(app, { db: opts.db });
  const scheduled = registerScheduled(app, { db: opts.db, hub: live.hub, dispatcher: live.dispatcher, notifier: notifier ?? undefined, payments, createTrip: v2.createTrip });
  registerConsents(app, { db: opts.db });

  /**
   * Rider changes the destination of a taxi ride, before or during it (Mr. Kozah 2026-12-17). The driver
   * gets the new drop-off live and navigation reroutes. The meter still sets the fare: the new estimate
   * (pickup, stops, new drop-off) is shown to the rider and kept with the change for staff.
   */
  app.patch('/v1/trips/:id/destination', async (req, reply) => {
    const me = requireRole(req, reply, 'rider');
    if (!me) return reply;
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const body = z.object({ dropoff: point, dropoff_address: z.string().max(300).optional() }).safeParse(req.body);
    if (!body.success) return reply.status(400).send({ error: 'dropoff_invalid' });
    const t = (await opts.db.query(
      `SELECT id, service_type, status, customer_id, conditions, stops, dropoff_address,
              ST_Y(pickup_point::geometry) AS pickup_lat, ST_X(pickup_point::geometry) AS pickup_lng
         FROM trips WHERE id = $1`, [id])).rows[0];
    if (!t || t.customer_id !== me.userId) return reply.status(404).send({ error: 'trip_not_found' });
    if (t.service_type !== 'taxi') return reply.status(400).send({ error: 'destination_taxi_only' });
    if (!['requested', 'matched', 'arrived', 'in_progress'].includes(t.status)) return reply.status(409).send({ error: 'trip_changed' });
    const p = await price({
      service_type: 'taxi', operator_type: 'taxi', pickup: { lat: t.pickup_lat, lng: t.pickup_lng }, dropoff: body.data.dropoff,
      stops: t.stops ?? [], conditions: t.conditions ?? [], tip_rate: 0, expected_wait_seconds: 0,
    });
    if ('error' in p && p.error) return reply.status(p.error.status).send(p.error.body);
    const change = {
      at: new Date().toISOString(), from_address: t.dropoff_address ?? null, to_address: body.data.dropoff_address ?? null,
      lat: body.data.dropoff.lat, lng: body.data.dropoff.lng, estimate_cents: p.q.total_cents,
    };
    const upd = await opts.db.query(
      `UPDATE trips SET dropoff_point = ST_MakePoint($2, $3)::geography, dropoff_address = $4,
              destination_changes = destination_changes || jsonb_build_array($5::jsonb)
        WHERE id = $1 AND status = ANY('{requested,matched,arrived,in_progress}') RETURNING driver_id, status`,
      [id, body.data.dropoff.lng, body.data.dropoff.lat, body.data.dropoff_address ?? null, JSON.stringify(change)]);
    if (!upd.rowCount) return reply.status(409).send({ error: 'trip_changed' });
    const row = (await live.dispatcher.trip(id))!;
    // The driver's live trip (chaining ETAs, rider ETA) heads to the new drop-off too.
    if (upd.rows[0].driver_id) {
      await live.hub.attachTrip(upd.rows[0].driver_id, {
        id, customer_id: t.customer_id, service_type: 'taxi', status: upd.rows[0].status,
        pickup: { lat: t.pickup_lat, lng: t.pickup_lng }, dropoff: body.data.dropoff,
      });
    }
    await live.dispatcher.publish(row);
    return { trip: await live.dispatcher.riderTrip(row), estimate: p.q, pricing: { basis: 'meter', range: meterEstimateRange(p.q) } };
  });

  /**
   * Rider adds a stop to a taxi ride, before or during it. Not a destination change: the drop-off stays,
   * the stop goes after the ones already there (the driver may have done those) and before the drop-off.
   */
  app.post('/v1/trips/:id/stops', async (req, reply) => {
    const me = requireRole(req, reply, 'rider');
    if (!me) return reply;
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const body = z.object({ stop: point.extend({ address: z.string().max(300).optional() }) }).safeParse(req.body);
    if (!body.success) return reply.status(400).send({ error: 'stop_invalid' });
    const { stop } = body.data;
    const t = (await opts.db.query(
      `SELECT id, service_type, status, customer_id, conditions, stops,
              ST_Y(pickup_point::geometry) AS pickup_lat, ST_X(pickup_point::geometry) AS pickup_lng,
              ST_Y(dropoff_point::geometry) AS dropoff_lat, ST_X(dropoff_point::geometry) AS dropoff_lng
         FROM trips WHERE id = $1`, [id])).rows[0];
    if (!t || t.customer_id !== me.userId) return reply.status(404).send({ error: 'trip_not_found' });
    if (t.service_type !== 'taxi') return reply.status(400).send({ error: 'stops_taxi_only' });
    if (!['requested', 'matched', 'arrived', 'in_progress'].includes(t.status)) return reply.status(409).send({ error: 'trip_changed' });
    const before = t.stops ?? [];
    // price() also refuses a stop past the market's limit (too_many_stops).
    const p = await price({
      service_type: 'taxi', operator_type: 'taxi', pickup: { lat: t.pickup_lat, lng: t.pickup_lng }, dropoff: { lat: t.dropoff_lat, lng: t.dropoff_lng },
      stops: [...before, stop], conditions: t.conditions ?? [], tip_rate: 0, expected_wait_seconds: 0,
    });
    if ('error' in p && p.error) return reply.status(p.error.status).send(p.error.body);
    const added = { lat: stop.lat, lng: stop.lng, address: stop.address ?? null };
    const change = {
      kind: 'stop_added', at: new Date().toISOString(), from_address: null, to_address: added.address,
      lat: stop.lat, lng: stop.lng, estimate_cents: p.q.total_cents,
    };
    // Only if the stops are still those just priced: two quick taps can't pass the limit.
    const upd = await opts.db.query(
      `UPDATE trips SET stops = COALESCE(stops, '[]'::jsonb) || jsonb_build_array($2::jsonb),
              destination_changes = destination_changes || jsonb_build_array($3::jsonb)
        WHERE id = $1 AND status = ANY('{requested,matched,arrived,in_progress}') AND COALESCE(stops, '[]'::jsonb) = $4::jsonb`,
      [id, JSON.stringify(added), JSON.stringify(change), JSON.stringify(before)]);
    if (!upd.rowCount) return reply.status(409).send({ error: 'trip_changed' });
    const row = (await live.dispatcher.trip(id))!;
    await live.dispatcher.publish(row);
    return { trip: await live.dispatcher.riderTrip(row), estimate: p.q, pricing: { basis: 'meter', range: meterEstimateRange(p.q) } };
  });
  registerContactChange(app, { db: opts.db, auth });
  const deletionDeps = {
    db: opts.db, auth, store, hub: live.hub, gateway: (account?: StripeAccountKey) => payments?.gatewayFor(account) ?? null,
    log: (m: string, e?: unknown) => app.log.warn(e ?? {}, m),
  };
  registerAccountDeletion(app, deletionDeps);
  // Daily: retry failed Stripe/file clean-up of deleted accounts, and purge records past their retention date.
  if (process.env.NODE_ENV !== 'test' && process.env.ACCOUNT_PURGE !== 'off') {
    ops.beats.expect('account_purge', 24 * 3_600_000);
    const purge = () => once('account-purge', 24 * 3_600_000, () => retryPendingExternal(deletionDeps)
      .then(() => purgeExpiredAccounts(opts.db))
      .then((r) => { if (r.purged) app.log.info(r, 'purged expired deleted accounts'); }))
      .then(() => ops.beats.ok('account_purge'))
      .catch((e) => { ops.beats.failed('account_purge', e); app.log.error(e, 'account purge'); });
    const first = setTimeout(purge, 60_000); first.unref();
    const daily = setInterval(purge, 24 * 3_600_000); daily.unref();
    app.addHook('onClose', async () => { clearTimeout(first); clearInterval(daily); });
  }

  // ---------------------------------------------------------------- daily vehicle inspection
  const inspections = new Inspections(opts.db);
  // A certification that runs out during a shift: taxi offers stop and the driver leaves taxi mode
  // (taxi -> offline, both -> parcel) once no taxi trip is under way. Every 5 minutes.
  const expire = (driverId?: string) => expireInspections(opts.db, async (id, next) => {
    if (next === 'offline') await qcBilling.shiftChanged(id, false);
    await live.dispatcher.refreshDriver(id);
    app.log.info({ driver: id, mode: next }, 'vehicle inspection no longer valid: left taxi mode');
  }, driverId);
  registerInspections(app, {
    db: opts.db, inspections,
    // A defect signed while online ends taxi mode at once.
    onChanged: async (id) => { await expire(id); await live.dispatcher.refreshDriver(id); },
  });
  if (process.env.NODE_ENV !== 'test') {
    const inspTimer = setInterval(() => {
      once('inspection-expiry', 5 * 60_000, () => expire()).catch((e) => app.log.error(e, 'inspection expiry'));
    }, 5 * 60_000);
    inspTimer.unref();
    app.addHook('onClose', async () => clearInterval(inspTimer));
  }

  // ---------------------------------------------------------------- driver mode
  app.post('/v1/drivers/me/mode', async (req, reply) => {
    const me = await requireDriver(req, reply, opts.db);
    if (!me) return reply;
    const driverId = me.driverId;
    const { mode } = ModeBody.parse(req.body);
    const d = await repo.getDriver(driverId);
    if (!d) return reply.status(404).send({ error: 'driver_not_found' });

    const wantsTaxi = mode === 'taxi' || mode === 'both';
    if (wantsTaxi && d.driver_class === 'delivery_only') {
      return reply.status(403).send({ error: 'taxi_not_permitted', detail: 'Delivery-only accounts cannot switch to taxi mode.' });
    }
    if (wantsTaxi && !d.taxi_approved) {
      return reply.status(403).send({ error: 'taxi_not_approved', detail: 'Taxi documents are not all verified yet.' });
    }
    if (mode !== 'offline' && d.status !== 'approved') {
      return reply.status(403).send({ error: 'account_not_approved', status: d.status });
    }
    if (wantsTaxi) {
      // Quebec: rides go in a car on the répondant's register (CTQ), so a Quebec taxi driver needs a verified one.
      // Both checks at once: each is a round trip to the database, and the driver is waiting on the switch.
      const [qcRes, block] = await Promise.all([opts.db.query(
        `SELECT EXISTS (SELECT 1 FROM driver_permits p JOIN jurisdictions j ON j.id = p.jurisdiction_id
                         WHERE p.driver_id = d.id AND p.verified_status = 'verified' AND (j.code = 'CA-QC' OR j.code LIKE 'CA-QC-%')) AS serves_qc,
                v.registered_at IS NOT NULL AND v.struck_off_at IS NULL AS car_ok
           FROM drivers d LEFT JOIN vehicles v ON v.id = d.current_vehicle_id WHERE d.id = $1`, [driverId]),
        // Pro Taxi daily vehicle inspection: a valid certification for the car on file (Quebec by default).
        inspections.taxiBlock(driverId)]);
      const qc = qcRes.rows[0];
      if (qc?.serves_qc && !qc.car_ok) {
        return reply.status(403).send({ error: 'vehicle_not_registered', detail: 'Your car must be verified before you take rides in Quebec.' });
      }
      if (block) return reply.status(403).send({ error: block });
    }
    const updated = await repo.setDriverMode(driverId, mode); // DB CHECK constraints are the final backstop
    await Promise.all([
      qcBilling.shiftChanged(driverId, mode !== 'offline'),
      // Dispatch sees the new mode at once; the full profile (permits, inspection, acceptance) is
      // re-read in the background, so the switch answers in a fraction of a second.
      live.dispatcher.switchMode(driverId, mode),
    ]);
    return updated;
  });

  // ---------------------------------------------------------------- vehicle seats
  // Vans and 6+ seat vehicles tag their passenger seats, so riders with a party of 5+ are matched to them.
  app.post('/v1/drivers/me/seats', async (req, reply) => {
    const me = await requireDriver(req, reply, opts.db);
    if (!me) return reply;
    const body = SeatsBody.safeParse(req.body);
    if (!body.success) return reply.status(400).send({ error: 'seats_invalid' });
    const { rows } = await opts.db.query(
      `UPDATE drivers SET passenger_seats = $2 WHERE id = $1 AND vehicle_type IN ('car', 'suv_van') RETURNING passenger_seats`,
      [me.driverId, body.data.passenger_seats]);
    if (!rows.length) return reply.status(409).send({ error: 'seats_need_car' });
    await live.dispatcher.refreshDriver(me.driverId);
    return { passenger_seats: rows[0].passenger_seats };
  });

  // ---------------------------------------------------------------- driver accounts (staff)
  // A new driver account is pending_review and cannot go online until staff approve it here,
  // after reviewing the driver's documents in the permit queue. Suspending takes the driver offline at once.
  app.get('/v1/admin/drivers', async (req, reply) => {
    if (!requireRole(req, reply, 'admin')) return reply;
    const { status } = z.object({ status: z.enum(['pending_review', 'approved', 'suspended']).optional() }).parse(req.query);
    const { rows } = await opts.db.query(
      `SELECT d.id, d.fleet_number, u.full_name, u.phone_e164 AS phone, d.driver_class, d.vehicle_type, d.status, d.taxi_approved, d.test_driver,
              d.active_mode, d.created_at, d.tax_remitter,
              count(p.*) FILTER (WHERE p.verified_status = 'verified')::int AS documents_verified,
              count(p.*) FILTER (WHERE p.verified_status = 'pending')::int  AS documents_pending,
              count(p.*) FILTER (WHERE p.verified_status = 'rejected')::int AS documents_rejected,
              ${driverRatingSql('d.id')} AS rating,
              -- Completed work by service, so staff can tell taxi drivers from couriers.
              (SELECT count(*) FROM trips t WHERE t.driver_id = d.id AND t.status = 'completed' AND t.service_type = 'taxi')::int AS taxi_trips,
              (SELECT count(*) FROM trips t WHERE t.driver_id = d.id AND t.status = 'completed' AND t.service_type = 'parcel')::int AS parcel_trips
         FROM drivers d JOIN users u ON u.id = d.user_id
         LEFT JOIN driver_permits p ON p.driver_id = d.id
        WHERE ($1::text IS NULL OR d.status = $1)
        GROUP BY d.id, u.id ORDER BY d.created_at DESC LIMIT 500`, [status ?? null]);
    return rows.map((r) => ({ ...r, rating: ratingSummary(r.rating) }));
  });

  app.post('/v1/admin/drivers/:id/status', async (req, reply) => {
    if (!requireRole(req, reply, 'admin')) return reply;
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const { status, reason, test_driver } = z.object({
      status: z.enum(['approved', 'suspended']), reason: z.string().trim().max(500).optional(),
      /** Super admin only: approve without the document review, as a test driver (see migration 0027). */
      test_driver: z.boolean().optional(),
    }).parse(req.body);
    const asTest = status === 'approved' && test_driver === true;
    if (asTest && !isSuperAdmin(req.auth ?? {})) return reply.status(403).send({ error: 'super_admin_only' });
    const docs = (await opts.db.query(
      `SELECT count(*) FILTER (WHERE verified_status = 'verified')::int AS verified,
              count(*) FILTER (WHERE verified_status = 'pending')::int AS pending
         FROM driver_permits WHERE driver_id = $1`, [id])).rows[0];
    if (status === 'approved' && !asTest && (docs.pending > 0 || docs.verified === 0)) {
      // Review every document first, so nobody is approved on an unread file.
      return reply.status(409).send({ error: 'documents_not_reviewed', verified: docs.verified, pending: docs.pending });
    }
    const row = (await opts.db.query(
      `WITH before AS (SELECT status FROM drivers WHERE id = $1)
       UPDATE drivers SET status = $2, active_mode = CASE WHEN $2 = 'suspended' THEN 'offline' ELSE active_mode END,
              -- Approval after document review is the moment the driver joins the CTQ register (s. 27); a test driver doesn't.
              registered_at = CASE WHEN $2 = 'approved' AND NOT $3 THEN COALESCE(registered_at, now()) ELSE registered_at END,
              conditions_verified_at = CASE WHEN $2 = 'approved' AND NOT $3 THEN now() ELSE conditions_verified_at END,
              test_driver = CASE WHEN $2 = 'approved' THEN $3 ELSE test_driver END,
              taxi_approved = CASE WHEN $3 THEN driver_class <> 'delivery_only' ELSE taxi_approved END
        WHERE id = $1 RETURNING id, status, active_mode, taxi_approved, test_driver, (SELECT status FROM before) AS was`, [id, status, asTest])).rows[0];
    if (!row) return reply.status(404).send({ error: 'driver_not_found' });
    const { was, ...changed } = row;
    if (was !== status || asTest) await logDriverEvent(opts.db, id, req.auth?.userId, 'status', { from: was, to: status, ...(asTest ? { test_driver: true } : {}) }, reason);
    await live.dispatcher.refreshDriver(id);
    req.log.info({ driver: id, status, test_driver: asTest, by: req.auth?.userId }, 'driver account status changed');
    return changed;
  });

  // ---------------------------------------------------------------- onboarding schema
  app.get('/v1/onboarding/schema', async (req, reply) => {
    const q = OnboardingQuery.parse(req.query);
    const chain = await repo.jurisdictionChain(q.lat, q.lng);
    if (chain.length === 0) return reply.status(422).send({ error: 'outside_service_area' });
    const schema = (await repo.publishedOnboardingSchema(chain, q.class)) ?? bundledSchema(chain.map((c) => c.code), q.class);
    if (!schema) return reply.status(404).send({ error: 'no_onboarding_schema', jurisdiction: chain.map((c) => c.code) });
    return schema;
  });

  return Object.assign(app, { live, payments, scheduled });
}

/** CTQ operator identifier and Quick Method rates for the Quebec reports. */
export function quebecReportOptions(env: Record<string, string | undefined>) {
  const rate = (v: string | undefined, d: number) => {
    if (!v) return d;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0 || n >= 0.2) throw new Error('QC_QUICK_METHOD_* must be a fraction, e.g. 0.036');
    return n;
  };
  return {
    operatorId: env.CTQ_OPERATOR_ID || null,
    quickMethod: { gst: rate(env.QC_QUICK_METHOD_GST, 0.036), qst: rate(env.QC_QUICK_METHOD_QST, 0.066) },
  };
}

/** CORS_ORIGIN as a list. Production must name its origins. */
export function corsOrigins(env: Record<string, string | undefined>): string[] | '*' {
  const raw = (env.CORS_ORIGIN ?? '').trim();
  if (!raw || raw === '*') {
    if (env.NODE_ENV === 'production') throw new Error('Set CORS_ORIGIN to the admin portal origin(s) in production, e.g. https://admin.example.ca');
    return '*';
  }
  return raw.split(',').map((o) => o.trim().replace(/\/$/, '')).filter(Boolean);
}

export function createPool(url = process.env.DATABASE_URL) {
  return new pg.Pool({ connectionString: url });
}

/** TAXI_CLOSED_AREAS=CA-ON-OTTAWA,... : jurisdictions where taxi pickups are switched off. */
export function taxiClosedAreasFromEnv(env: NodeJS.ProcessEnv = process.env): string[] {
  return (env.TAXI_CLOSED_AREAS ?? '').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
}

/** The brand fields riders may see (no fee, no tax numbers). */
export function publicBrand(m: MarketSettings) {
  return {
    market: m.market,
    ...m.brand,
    powered_by_fr: poweredByLine(m.brand, 'fr'),
    powered_by_en: poweredByLine(m.brand, 'en'),
    /** Legal names of the companies running taxis and deliveries here (null = TransPo). */
    operator_name: m.operator?.legal_name ?? null,
    parcel_operator_name: m.parcel_operator?.legal_name ?? null,
  };
}
