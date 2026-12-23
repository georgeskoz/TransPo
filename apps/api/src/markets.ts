import { logDriverEvent } from './driver-events';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { defaultMarket, isQuebec, tariffEditErrors, type TaxRemitter } from '@transpo/pricing';
import type pg from 'pg';
import { z } from 'zod';
import { isAdminStaff, requireRole } from './auth';
import { NEARBY_MAX_M, NEARBY_MIN_M } from './push';
import { SCHEDULING_LIMITS, DELAY_MAX, DELAY_MIN, NO_SHOW_WAIT_MAX, NO_SHOW_WAIT_MIN, MAX_STOPS_LIMIT, MAX_TAXIS_LIMIT, CHAIN_RADIUS_MAX, CHAIN_RADIUS_MIN, OFFER_TIMEOUT_MAX, OFFER_TIMEOUT_MIN, OUT_OF_CITY_MAX_CENTS, SEARCH_RADIUS_MAX, SEARCH_RADIUS_MIN } from '@transpo/dispatch';
import { parsePeriod, toCsv, type Report } from './quebec/reports';

const TZ = 'America/Toronto';
const money = (c: number) => (c / 100).toFixed(2);

const FeeRuleBody = z.object({
  rate: z.number().min(0).max(0.5),
  flat_cents: z.number().int().min(0).max(10_000),
});
const FeesBody = z.object({ taxi: FeeRuleBody, parcel: FeeRuleBody });
const Remitter = z.enum(['driver', 'agent', 'platform']);
const Reason = z.string().trim().max(500).optional();
const BrandBody = z.object({
  name: z.string().trim().min(1).max(40),
  tagline_fr: z.string().trim().max(80).nullable(),
  tagline_en: z.string().trim().max(80).nullable(),
  powered_by: z.boolean(),
  logo_url: z.string().regex(/^https:\/\/\S+$/, 'https URL').max(500).nullable(),
  color: z.string().regex(/^#[0-9A-Fa-f]{6}$/).nullable(),
});
const MarketPatch = z.object({
  platform_fee: FeesBody.optional(),
  brand: BrandBody.optional(),
  receipt: z.object({ show_operator: z.boolean() }).optional(),
  /** remitter null = back to the environment default. */
  tax: z.object({ remitter: Remitter.nullable(), fee_tax: z.boolean().optional() }).optional(),
  /** Express parcel surcharge, fraction of the pre-tax delivery price (0.3 = 30 %). */
  parcel: z.object({ express_rate: z.number().min(0).max(1) }).optional(),
  /** Daily vehicle inspection before taxi rides: required or not, and hours a certification stays valid. */
  inspection: z.object({ required: z.boolean(), valid_hours: z.number().int().min(1).max(72) }).optional(),
  /** Rider push "your driver is nearby": once, when the driver is this many metres (straight line) from the pickup. */
  rider_alerts: z.object({ nearby_m: z.number().int().min(NEARBY_MIN_M).max(NEARBY_MAX_M) }).optional(),
  /** Live dispatch: seconds each driver has to accept, and taxi trip chaining near a drop-off. */
  dispatch: z.object({
    offer_timeout_sec: z.number().int().min(OFFER_TIMEOUT_MIN).max(OFFER_TIMEOUT_MAX),
    chain_enabled: z.boolean(),
    /** null = no distance limit (the default). */
    chain_radius_m: z.number().int().min(CHAIN_RADIUS_MIN).max(CHAIN_RADIUS_MAX).nullable(),
    /** How far around the pickup to look for drivers, metres (null = default, ~5 km). Smaller at rush hour. */
    search_radius_m: z.number().int().min(SEARCH_RADIUS_MIN).max(SEARCH_RADIUS_MAX).nullable(),
    /** Nobody within the radius: offer the ride to the whole fleet at once, first to accept gets it. */
    fleet_broadcast: z.boolean(),
    /** Out-of-city dispatch charge, cents (tax treatment as the meter). null = none. */
    out_of_city_cents: z.number().int().min(0).max(OUT_OF_CITY_MAX_CENTS).nullable(),
  }).partial().optional(),
  /** Pickup timing: minutes before a driver on the way is flagged late (two levels), and the no-show wait after "Arrived". */
  pickup_rules: z.object({
    delay_warn_min: z.number().int().min(DELAY_MIN).max(DELAY_MAX),
    delay_alert_min: z.number().int().min(DELAY_MIN).max(DELAY_MAX),
    no_show_wait_min: z.number().int().min(NO_SHOW_WAIT_MIN).max(NO_SHOW_WAIT_MAX),
    /** Stops a taxi rider may add between pickup and drop-off (0 = off). */
    max_stops: z.number().int().min(0).max(MAX_STOPS_LIMIT).optional(),
    /** Taxis a rider may order at once (1 = off). */
    max_taxis: z.number().int().min(1).max(MAX_TAXIS_LIMIT).optional(),
  }).refine((r) => r.delay_alert_min >= r.delay_warn_min, { message: 'delay_alert_min must be at least delay_warn_min' }).optional(),
  /** Booked rides: offer lead time, booking window, rider reminder, "arrive by" margin (minutes / days). */
  scheduling: z.object({
    lead_min: z.number().int().min(SCHEDULING_LIMITS.lead_min[0]).max(SCHEDULING_LIMITS.lead_min[1]),
    min_ahead_min: z.number().int().min(SCHEDULING_LIMITS.min_ahead_min[0]).max(SCHEDULING_LIMITS.min_ahead_min[1]),
    max_days: z.number().int().min(SCHEDULING_LIMITS.max_days[0]).max(SCHEDULING_LIMITS.max_days[1]),
    reminder_min: z.number().int().min(SCHEDULING_LIMITS.reminder_min[0]).max(SCHEDULING_LIMITS.reminder_min[1]),
    arrive_buffer_min: z.number().int().min(SCHEDULING_LIMITS.arrive_buffer_min[0]).max(SCHEDULING_LIMITS.arrive_buffer_min[1]),
  }).refine((r) => r.min_ahead_min >= r.lead_min, { message: 'min_ahead_min must be at least lead_min' }).optional(),
  /** Who runs taxis and deliveries in the market (operator codes; null = TransPo itself). */
  operators: z.object({ taxi: z.string().max(40).nullable().optional(), parcel: z.string().max(40).nullable().optional() }).optional(),
  reason: Reason,
});
const blank = (v: string | null | undefined) => (v == null || v.trim() === '' ? null : v.trim());
const OperatorBody = z.object({
  legal_name: z.string().trim().min(1).max(120),
  display_name: z.string().trim().min(1).max(40),
  // CRA: 123456789RT0001. Revenu Québec: 1234567890TQ0001. NEQ: 10 digits.
  gst_hst_number: z.string().regex(/^\d{9}\s?RT\s?\d{4}$/i).nullable().or(z.literal('')).transform(blank),
  qst_number: z.string().regex(/^\d{10}\s?TQ\s?\d{4}$/i).nullable().or(z.literal('')).transform(blank),
  neq: z.string().regex(/^\d{10}$/).nullable().or(z.literal('')).transform(blank),
  ctq_number: z.string().max(40).nullable().or(z.literal('')).transform(blank),
  address: z.string().max(300).nullable().optional().or(z.literal('')).transform(blank),
  logo_url: z.string().regex(/^https:\/\/\S+$/, 'https URL').max(500).nullable().optional().or(z.literal('')).transform(blank),
  /** What it runs: taxis, deliveries or both. */
  services: z.array(z.enum(['taxi', 'parcel'])).min(1).max(2).optional(),
  /** Markets (jurisdiction codes) where it runs those services. It replaces the operator there for each of them. */
  markets: z.array(z.string().max(40)).max(50).optional(),
  reason: Reason,
});
const OPERATOR_COLS = ['legal_name', 'display_name', 'gst_hst_number', 'qst_number', 'neq', 'ctq_number', 'address', 'logo_url', 'services'] as const;
const normTaxNo = (v: string | null) => (v ? v.replace(/\s+/g, '').toUpperCase() : null);
/** A code for a new operator from its name: 'Taxi Hull Inc.' -> 'TAXI_HULL_INC'. */
export function operatorCode(name: string) {
  const c = name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 30);
  return c || 'OPERATOR';
}
const TariffBody = z.object({
  base_fare_cents: z.number(), per_km_cents: z.number(), per_min_wait_cents: z.number(),
  min_fare_cents: z.number(), multiplier: z.number(), max_surge_multiplier: z.number(),
  reason: Reason,
});

type Area = 'market' | 'platform_fee' | 'brand' | 'receipt' | 'tax' | 'operator' | 'tariff' | 'driver_tax' | 'parcel' | 'inspection' | 'rider_alerts' | 'dispatch' | 'pickup_rules' | 'scheduling' | 'rating_reasons';
type Db = pg.Pool | pg.PoolClient;

/** One line in the settings log: who changed what, from what, to what, and why. */
export async function logChange(db: Db, by: string, area: Area, target: string, before: unknown, after: unknown, reason?: string) {
  await db.query(
    `INSERT INTO settings_changes (changed_by, changed_by_name, area, target, before, after, reason)
     SELECT $1, COALESCE(u.full_name, u.email), $2, $3, $4::jsonb, $5::jsonb, $6 FROM (SELECT $1::uuid AS id) x LEFT JOIN users u ON u.id = x.id`,
    [by, area, target, before == null ? null : JSON.stringify(before), after == null ? null : JSON.stringify(after), reason || null]);
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Staff: business settings (Paramètres in the portal) and the platform fee report.
 *  GET  /v1/admin/markets                       every market's settings in force, the defaults, places without a market
 *  POST /v1/admin/markets                       start a market for a jurisdiction (TransPo brand, default fee)
 *  PUT  /v1/admin/markets/:code                 fees, brand, receipt and GST/QST mode (a new version; old trips keep theirs)
 *  PUT  /v1/admin/markets/:code/fees            fees only (kept for older portals)
 *  GET  /v1/admin/operators                     every operator (taxi and delivery companies) and the markets it runs
 *  POST /v1/admin/operators                     add an operator: legal name, address, GST/QST, logo, services, markets
 *  PUT  /v1/admin/operators/:code               change an operator's details, services and markets
 *  PUT  /v1/admin/tariffs/:id                   new version of a tariff (taxi meter / parcel price)
 *  PUT  /v1/admin/drivers/:id/tax-remitter      one driver's GST/QST exception
 *  GET  /v1/admin/settings/changes              the log of every change above
 *  GET  /v1/admin/reports/platform-fees?period=2026-12[&format=csv]
 * Reading needs a staff sign-in; changing needs the 'admin' staff role (reviewers only read).
 */
export function registerMarkets(app: FastifyInstance, deps: {
  db: pg.Pool; defaultFeeRate: number;
  /** GST/QST mode when a market sets none: QC_TAX_REMITTER in Quebec, PAYMENTS_TAX_REMITTER elsewhere. */
  taxDefaults?: { quebec: TaxRemitter; other: TaxRemitter };
}) {
  const { db } = deps;
  const taxDefaults = deps.taxDefaults ?? { quebec: 'driver', other: 'driver' };
  const defaultFor = (code: string): TaxRemitter => (isQuebec(code) ? taxDefaults.quebec : taxDefaults.other);
  // Placeholder fees (seeded, never agreed) are fine for tests and a closed pilot, not for real money.
  if (process.env.NODE_ENV === 'production') {
    db.query(`SELECT DISTINCT ON (m.jurisdiction_id) j.code, (m.platform_fee->>'placeholder')::boolean AS placeholder
                FROM market_settings m JOIN jurisdictions j ON j.id = m.jurisdiction_id ORDER BY m.jurisdiction_id, m.version DESC`)
      .then(({ rows }) => {
        const codes = rows.filter((r) => r.placeholder).map((r) => r.code);
        if (codes.length) app.log.warn({ markets: codes }, 'platform fees are still placeholders: set them in the portal (Paramètres)');
      })
      .catch(() => undefined);
  }

  /** Staff who may change settings (admin or super admin); everyone else gets 403. */
  function settingsAdmin(req: FastifyRequest, reply: FastifyReply) {
    const me = requireRole(req, reply, 'admin');
    if (!me) return null;
    if (!isAdminStaff(me)) {
      reply.status(403).send({ error: 'settings_admin_only', detail: 'Only admin staff can change settings.' });
      return null;
    }
    return me;
  }

  app.get('/v1/admin/markets', async (req, reply) => {
    if (!requireRole(req, reply, 'admin')) return reply;
    const { rows } = await db.query(
      `SELECT DISTINCT ON (m.jurisdiction_id) m.id, j.code AS market, j.name AS jurisdiction_name, m.version, m.effective_from, m.created_at,
              m.brand, m.platform_fee, m.receipt, m.tax, m.parcel, m.inspection, m.rider_alerts, m.dispatch, m.pickup_rules, m.scheduling, row_to_json(o) AS operator, row_to_json(po) AS parcel_operator,
              (SELECT count(*)::int FROM drivers d WHERE d.tax_remitter IS NOT NULL AND d.deleted_at IS NULL
                  AND d.home_jurisdiction_id IN (SELECT id FROM jurisdictions c WHERE c.id = j.id OR c.parent_id = j.id)) AS driver_tax_exceptions
         FROM market_settings m JOIN jurisdictions j ON j.id = m.jurisdiction_id
         LEFT JOIN operators o ON o.code = m.operator_code LEFT JOIN operators po ON po.code = m.parcel_operator_code
        WHERE m.effective_from <= now()
        ORDER BY m.jurisdiction_id, m.version DESC`);
    const free = (await db.query(
      `SELECT j.code, j.name, j.level FROM jurisdictions j
        WHERE j.is_active AND NOT EXISTS (SELECT 1 FROM market_settings m WHERE m.jurisdiction_id = j.id)
        ORDER BY j.code`)).rows;
    return {
      markets: rows.sort((a, b) => a.market.localeCompare(b.market)).map((m) => ({
        ...m,
        tax: { remitter: m.tax?.remitter ?? null, default_remitter: defaultFor(m.market), in_force: m.tax?.remitter ?? defaultFor(m.market), fee_tax: m.tax?.fee_tax !== false },
      })),
      /** Everywhere else: TransPo, PLATFORM_FEE_RATE on the pre-tax fare. */
      default_fee_rate: deps.defaultFeeRate,
      /** GST/QST mode where no market sets one (environment). */
      tax_defaults: taxDefaults,
      /** Jurisdictions without a market yet (staff can start one). */
      available_jurisdictions: free,
    };
  });

  app.post('/v1/admin/markets', async (req, reply) => {
    const me = settingsAdmin(req, reply);
    if (!me) return reply;
    const body = z.object({ jurisdiction_code: z.string().max(40), reason: Reason }).parse(req.body);
    const d = defaultMarket(deps.defaultFeeRate);
    const { rows } = await db.query(
      `INSERT INTO market_settings (jurisdiction_id, version, brand, platform_fee, receipt, tax, created_by, effective_from)
       SELECT id, 1, $2, $3, $4, '{}', $5, now() FROM jurisdictions WHERE code = $1 AND is_active
       ON CONFLICT (jurisdiction_id, version) DO NOTHING
       RETURNING id, version`,
      [body.jurisdiction_code, d.brand, d.platform_fee, d.receipt, me.userId]);
    if (!rows[0]) {
      const exists = (await db.query(`SELECT 1 FROM jurisdictions WHERE code = $1`, [body.jurisdiction_code])).rowCount;
      return reply.status(exists ? 409 : 404).send({ error: exists ? 'market_exists' : 'jurisdiction_not_found' });
    }
    await logChange(db, me.userId, 'market', body.jurisdiction_code, null, { brand: d.brand, platform_fee: d.platform_fee }, body.reason);
    return reply.status(201).send(rows[0]);
  });

  /** Applies a patch as a new market version and logs each changed part. */
  async function updateMarket(code: string, patch: z.infer<typeof MarketPatch>, by: string, tx?: pg.PoolClient) {
    const client = tx ?? await db.connect();
    try {
      if (!tx) await client.query('BEGIN');
      const cur = (await client.query(
        `SELECT m.* FROM market_settings m JOIN jurisdictions j ON j.id = m.jurisdiction_id
          WHERE j.code = $1 ORDER BY m.version DESC LIMIT 1 FOR UPDATE OF m`, [code])).rows[0];
      if (!cur) { if (!tx) await client.query('ROLLBACK'); return null; }
      const ops = {
        taxi: patch.operators?.taxi === undefined ? cur.operator_code : patch.operators.taxi,
        parcel: patch.operators?.parcel === undefined ? cur.parcel_operator_code : patch.operators.parcel,
      };
      for (const c of [ops.taxi, ops.parcel]) {
        if (c && !(await client.query(`SELECT 1 FROM operators WHERE code = $1`, [c])).rowCount) {
          if (!tx) await client.query('ROLLBACK');
          return { error: 'operator_not_found' as const };
        }
      }
      const opsChanged = ops.taxi !== cur.operator_code || ops.parcel !== cur.parcel_operator_code;
      const next = {
        platform_fee: patch.platform_fee ? { taxi: patch.platform_fee.taxi, parcel: patch.platform_fee.parcel, placeholder: false } : cur.platform_fee,
        brand: patch.brand ? { ...cur.brand, ...patch.brand } : cur.brand,
        receipt: patch.receipt ? { ...cur.receipt, ...patch.receipt } : cur.receipt,
        tax: patch.tax ? { ...(patch.tax.remitter ? { ...cur.tax, remitter: patch.tax.remitter } : { ...cur.tax, remitter: undefined }), ...(patch.tax.fee_tax === undefined ? {} : { fee_tax: patch.tax.fee_tax }) } : cur.tax,
        parcel: patch.parcel ? { ...cur.parcel, express_rate: patch.parcel.express_rate } : cur.parcel,
        inspection: patch.inspection ? { ...cur.inspection, ...patch.inspection } : cur.inspection,
        rider_alerts: patch.rider_alerts ? { ...cur.rider_alerts, ...patch.rider_alerts } : cur.rider_alerts,
        dispatch: patch.dispatch ? { ...cur.dispatch, ...patch.dispatch } : cur.dispatch,
        pickup_rules: patch.pickup_rules ? { ...cur.pickup_rules, ...patch.pickup_rules } : cur.pickup_rules,
        scheduling: patch.scheduling ? { ...cur.scheduling, ...patch.scheduling } : cur.scheduling,
      };
      const changed = (['platform_fee', 'brand', 'receipt', 'tax', 'parcel', 'inspection', 'rider_alerts', 'dispatch', 'pickup_rules', 'scheduling'] as const).filter((k) => !same(cur[k] ?? {}, next[k] ?? {}));
      if (!changed.length && !opsChanged) { if (!tx) await client.query('ROLLBACK'); return { id: cur.id, version: cur.version, platform_fee: cur.platform_fee, unchanged: true }; }
      // A new version: trips already booked keep the rules they were priced with.
      const row = (await client.query(
        `INSERT INTO market_settings (jurisdiction_id, version, operator_code, parcel_operator_code, brand, platform_fee, receipt, tax, parcel, inspection, rider_alerts, dispatch, pickup_rules, scheduling, created_by, effective_from)
         VALUES ($1, $2, $3, $15, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, now())
         RETURNING id, version, operator_code, parcel_operator_code, platform_fee, brand, receipt, tax, parcel, inspection, rider_alerts, dispatch, pickup_rules, scheduling`,
        [cur.jurisdiction_id, cur.version + 1, ops.taxi, next.brand, next.platform_fee, next.receipt, next.tax, next.parcel, next.inspection, next.rider_alerts, next.dispatch, next.pickup_rules, next.scheduling, by, ops.parcel])).rows[0];
      for (const k of changed) await logChange(client, by, k, code, cur[k], next[k], patch.reason);
      if (opsChanged) await logChange(client, by, 'operator', code, { taxi: cur.operator_code, parcel: cur.parcel_operator_code }, ops, patch.reason);
      if (!tx) await client.query('COMMIT');
      return { ...row, changed: opsChanged ? [...changed, 'operators'] : changed };
    } catch (e) {
      if (!tx) await client.query('ROLLBACK');
      throw e;
    } finally {
      if (!tx) client.release();
    }
  }

  app.put('/v1/admin/markets/:code', async (req, reply) => {
    const me = settingsAdmin(req, reply);
    if (!me) return reply;
    const { code } = z.object({ code: z.string().max(40) }).parse(req.params);
    const body = MarketPatch.parse(req.body);
    const r = await updateMarket(code, body, me.userId);
    if (!r) return reply.status(404).send({ error: 'market_not_found' });
    if ('error' in r) return reply.status(400).send(r);
    req.log.info({ market: code, changed: (r as { changed?: string[] }).changed, by: me.userId }, 'market settings changed');
    return r;
  });

  app.put('/v1/admin/markets/:code/fees', async (req, reply) => {
    const me = settingsAdmin(req, reply);
    if (!me) return reply;
    const { code } = z.object({ code: z.string().max(40) }).parse(req.params);
    const body = FeesBody.extend({ reason: Reason }).parse(req.body);
    const r = await updateMarket(code, { platform_fee: { taxi: body.taxi, parcel: body.parcel }, reason: body.reason }, me.userId);
    if (!r) return reply.status(404).send({ error: 'market_not_found' });
    req.log.info({ market: code, fees: body, by: me.userId }, 'platform fee changed');
    return r;
  });

  /** The markets each operator runs, from the settings in force. */
  async function operatorMarkets(client: Db) {
    const { rows } = await client.query(
      `SELECT DISTINCT ON (m.jurisdiction_id) j.code AS market, j.name, m.operator_code, m.parcel_operator_code
         FROM market_settings m JOIN jurisdictions j ON j.id = m.jurisdiction_id
        WHERE m.effective_from <= now() ORDER BY m.jurisdiction_id, m.version DESC`);
    return rows as { market: string; name: string; operator_code: string | null; parcel_operator_code: string | null }[];
  }

  app.get('/v1/admin/operators', async (req, reply) => {
    if (!requireRole(req, reply, 'admin')) return reply;
    const [ops, markets] = await Promise.all([db.query(`SELECT * FROM operators ORDER BY created_at, code`), operatorMarkets(db)]);
    return {
      operators: ops.rows.map((o) => ({
        ...o,
        services: o.services ?? ['taxi', 'parcel'],
        markets: markets.filter((m) => m.operator_code === o.code || m.parcel_operator_code === o.code)
          .map((m) => ({ market: m.market, name: m.name, taxi: m.operator_code === o.code, parcel: m.parcel_operator_code === o.code })),
      })),
      /** Markets an operator can be put in (each has one taxi and one delivery operator at most). */
      markets: markets.map((m) => ({ market: m.market, name: m.name, taxi: m.operator_code, parcel: m.parcel_operator_code })).sort((a, b) => a.market.localeCompare(b.market)),
    };
  });

  /**
   * Puts the operator in the markets listed, for the services it runs (replacing the operator there),
   * and takes it out of the other markets it ran. Each market touched gets a new version.
   */
  async function placeOperator(client: pg.PoolClient, code: string, services: string[], markets: string[], by: string, reason?: string) {
    for (const m of await operatorMarkets(client)) {
      const want = markets.includes(m.market);
      const ops: { taxi?: string | null; parcel?: string | null } = {};
      for (const [svc, cur] of [['taxi', m.operator_code], ['parcel', m.parcel_operator_code]] as const) {
        const runs = want && services.includes(svc);
        if (runs && cur !== code) ops[svc] = code;
        else if (!runs && cur === code) ops[svc] = null;
      }
      if (Object.keys(ops).length) await updateMarket(m.market, { operators: ops, reason }, by, client);
    }
  }

  app.post('/v1/admin/operators', async (req, reply) => {
    const me = settingsAdmin(req, reply);
    if (!me) return reply;
    const { reason, markets, ...body } = OperatorBody.parse(req.body);
    const services = body.services ?? ['taxi', 'parcel'];
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      const known = new Set((await operatorMarkets(client)).map((m) => m.market));
      const unknown = (markets ?? []).filter((m) => !known.has(m));
      if (unknown.length) { await client.query('ROLLBACK'); return reply.status(400).send({ error: 'market_not_found', markets: unknown }); }
      // Same legal name twice is almost always a double click.
      if ((await client.query(`SELECT 1 FROM operators WHERE lower(legal_name) = lower($1)`, [body.legal_name])).rowCount) {
        await client.query('ROLLBACK'); return reply.status(409).send({ error: 'operator_exists' });
      }
      const base = operatorCode(body.display_name || body.legal_name);
      let code = base;
      for (let i = 2; (await client.query(`SELECT 1 FROM operators WHERE code = $1`, [code])).rowCount; i++) code = `${base.slice(0, 27)}_${i}`;
      const row = (await client.query(
        `INSERT INTO operators (code, legal_name, display_name, gst_hst_number, qst_number, neq, ctq_number, address, logo_url, services)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`,
        [code, body.legal_name, body.display_name, normTaxNo(body.gst_hst_number), normTaxNo(body.qst_number), body.neq, body.ctq_number,
          body.address ?? null, body.logo_url ?? null, services])).rows[0];
      await logChange(client, me.userId, 'operator', code, null, Object.fromEntries(OPERATOR_COLS.map((c) => [c, row[c]])), reason);
      if (markets?.length) await placeOperator(client, code, services, markets, me.userId, reason);
      await client.query('COMMIT');
      return reply.status(201).send(row);
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  });

  app.put('/v1/admin/operators/:code', async (req, reply) => {
    const me = settingsAdmin(req, reply);
    if (!me) return reply;
    const { code } = z.object({ code: z.string().max(40) }).parse(req.params);
    const { reason, markets, ...body } = OperatorBody.parse(req.body);
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      const cur = (await client.query(`SELECT * FROM operators WHERE code = $1 FOR UPDATE`, [code])).rows[0];
      if (!cur) { await client.query('ROLLBACK'); return reply.status(404).send({ error: 'operator_not_found' }); }
      // Fields left out (older portals) keep their value.
      const next = {
        legal_name: body.legal_name, display_name: body.display_name,
        gst_hst_number: normTaxNo(body.gst_hst_number), qst_number: normTaxNo(body.qst_number), neq: body.neq, ctq_number: body.ctq_number,
        address: body.address === undefined ? cur.address : body.address,
        logo_url: body.logo_url === undefined ? cur.logo_url : body.logo_url,
        services: body.services ?? cur.services,
      };
      const before = Object.fromEntries(OPERATOR_COLS.map((c) => [c, cur[c]]));
      const row = (await client.query(
        `UPDATE operators SET legal_name = $2, display_name = $3, gst_hst_number = $4, qst_number = $5, neq = $6, ctq_number = $7,
                address = $8, logo_url = $9, services = $10, updated_at = now()
          WHERE code = $1 RETURNING *`,
        [code, next.legal_name, next.display_name, next.gst_hst_number, next.qst_number, next.neq, next.ctq_number, next.address, next.logo_url, next.services])).rows[0];
      if (!same(before, next)) await logChange(client, me.userId, 'operator', code, before, next, reason);
      if (markets || body.services) {
        const all = await operatorMarkets(client);
        const known = new Set(all.map((m) => m.market));
        const unknown = (markets ?? []).filter((m) => !known.has(m));
        if (unknown.length) { await client.query('ROLLBACK'); return reply.status(400).send({ error: 'market_not_found', markets: unknown }); }
        const where = markets ?? all.filter((m) => m.operator_code === code || m.parcel_operator_code === code).map((m) => m.market);
        await placeOperator(client, code, next.services, where, me.userId, reason);
      }
      await client.query('COMMIT');
      return row;
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  });

  app.put('/v1/admin/tariffs/:id', async (req, reply) => {
    const me = settingsAdmin(req, reply);
    if (!me) return reply;
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const { reason, ...edit } = TariffBody.parse(req.body);
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      const cur = (await client.query(
        `SELECT t.*, j.code FROM tariff_profiles t JOIN jurisdictions j ON j.id = t.jurisdiction_id WHERE t.id = $1 FOR UPDATE OF t`, [id])).rows[0];
      if (!cur) { await client.query('ROLLBACK'); return reply.status(404).send({ error: 'tariff_not_found' }); }
      const errors = tariffEditErrors(cur.service_type, edit);
      if (errors.length) { await client.query('ROLLBACK'); return reply.status(400).send({ error: 'invalid_tariff', errors, errors_en: tariffEditErrors(cur.service_type, edit, 'en') }); }
      const latest = (await client.query(
        `SELECT max(version)::int AS v FROM tariff_profiles WHERE jurisdiction_id = $1 AND service_type = $2 AND period = $3`,
        [cur.jurisdiction_id, cur.service_type, cur.period])).rows[0].v;
      if (latest !== cur.version) { await client.query('ROLLBACK'); return reply.status(409).send({ error: 'tariff_changed', detail: 'A newer version exists: reload.' }); }
      const fields = ['base_fare_cents', 'per_km_cents', 'per_min_wait_cents', 'min_fare_cents', 'multiplier', 'max_surge_multiplier'] as const;
      const before = Object.fromEntries(fields.map((f) => [f, Number(cur[f])]));
      if (same(before, Object.fromEntries(fields.map((f) => [f, edit[f]])))) { await client.query('ROLLBACK'); return { id: cur.id, version: cur.version, unchanged: true }; }
      // A new version from now on. Quotes and meters already priced keep the version they used.
      const row = (await client.query(
        `INSERT INTO tariff_profiles (jurisdiction_id, service_type, pricing_mode, period, window_start, window_end, base_fare_cents, per_km_cents,
                                      per_min_wait_cents, distance_increment_m, distance_increment_cents, wait_speed_kmh, min_fare_cents, multiplier,
                                      max_surge_multiplier, surcharges, taxes_included, version, effective_from, created_by)
         SELECT jurisdiction_id, service_type, pricing_mode, period, window_start, window_end, $2, $3, $4, distance_increment_m, distance_increment_cents,
                wait_speed_kmh, $5, $6, $7, surcharges, taxes_included, version + 1, now(), $8
           FROM tariff_profiles WHERE id = $1
         RETURNING id, version`,
        [id, edit.base_fare_cents, edit.per_km_cents, edit.per_min_wait_cents, edit.min_fare_cents, edit.multiplier, edit.max_surge_multiplier, me.userId])).rows[0];
      await logChange(client, me.userId, 'tariff', `${cur.code}/${cur.service_type}/${cur.period}`, before, Object.fromEntries(fields.map((f) => [f, edit[f]])), reason);
      await client.query('COMMIT');
      return row;
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  });

  app.put('/v1/admin/drivers/:id/tax-remitter', async (req, reply) => {
    const me = settingsAdmin(req, reply);
    if (!me) return reply;
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const body = z.object({ tax_remitter: Remitter.nullable(), reason: Reason }).parse(req.body);
    const cur = (await db.query(`SELECT tax_remitter FROM drivers WHERE id = $1`, [id])).rows[0];
    if (!cur) return reply.status(404).send({ error: 'driver_not_found' });
    const row = (await db.query(`UPDATE drivers SET tax_remitter = $2 WHERE id = $1 RETURNING id, tax_remitter`, [id, body.tax_remitter])).rows[0];
    if (cur.tax_remitter !== body.tax_remitter) {
      await logChange(db, me.userId, 'driver_tax', id, { tax_remitter: cur.tax_remitter }, { tax_remitter: body.tax_remitter }, body.reason);
      await logDriverEvent(db, id, me.userId, 'tax_remitter', { from: cur.tax_remitter, to: body.tax_remitter }, body.reason);
    }
    return row;
  });

  app.get('/v1/admin/settings/changes', async (req, reply) => {
    if (!requireRole(req, reply, 'admin')) return reply;
    const q = z.object({ target: z.string().max(80).optional(), area: z.string().max(20).optional(), limit: z.coerce.number().int().min(1).max(500).default(100) }).parse(req.query);
    const { rows } = await db.query(
      `SELECT id, changed_at, changed_by, changed_by_name, area, target, before, after, reason FROM settings_changes
        WHERE ($1::text IS NULL OR target = $1 OR target LIKE $1 || '/%') AND ($2::text IS NULL OR area = $2)
        ORDER BY changed_at DESC LIMIT $3`, [q.target ?? null, q.area ?? null, q.limit]);
    return { changes: rows };
  });

  app.get('/v1/admin/reports/platform-fees', async (req, reply) => {
    if (!requireRole(req, reply, 'admin')) return reply;
    const q = z.object({ period: z.string(), format: z.enum(['json', 'csv']).default('json') }).parse(req.query);
    let p;
    try { p = parsePeriod(q.period); } catch (e) { return reply.status(400).send({ error: 'invalid_period', detail: (e as Error).message }); }
    const r = await platformFeeReport(db, p.from, p.to, p.label);
    if (q.format === 'csv') {
      return reply.header('content-type', 'text/csv; charset=utf-8')
        .header('content-disposition', `attachment; filename="platform-fees-${p.label}.csv"`)
        .send(toCsv(r.detail));
    }
    return r;
  });
}

export interface FeeSummaryRow {
  market: string; operator_code: string | null; operator_name: string | null; service_type: 'taxi' | 'parcel';
  trips: number; charged_cents: number; refunded_cents: number; fee_cents: number; fee_net_cents: number; paid_out_cents: number;
}

/**
 * TransPo's fee on paid trips completed in a period (local dates, end exclusive), per market, operator
 * and service. A refund gives back the same share of the fee as of the charge (fee_net_cents), which
 * is what happens to the money when staff take back the driver's share proportionally.
 */
export async function platformFeeReport(db: pg.Pool, from: string, to: string, label: string) {
  const { rows } = await db.query(
    `SELECT t.id, to_char(t.completed_at AT TIME ZONE '${TZ}', 'YYYY-MM-DD"T"HH24:MI') AS completed_at, t.service_type,
            COALESCE(j.code, 'default') AS market, t.operator_code, op.legal_name AS operator_name, t.platform_fee_cents AS fee,
            pay.charged, pay.refunded, COALESCE(tr.paid, 0)::int AS paid_out
       FROM trips t
       LEFT JOIN market_settings m ON m.id = t.market_setting_id LEFT JOIN jurisdictions j ON j.id = m.jurisdiction_id
       LEFT JOIN operators op ON op.code = t.operator_code
       JOIN LATERAL (SELECT COALESCE(SUM(p.captured_cents), 0)::int AS charged, COALESCE(SUM(p.refunded_cents), 0)::int AS refunded
                       FROM payments p WHERE p.trip_id = t.id AND p.kind IN ('fare', 'fare_extra') AND p.status = 'captured') pay ON pay.charged > 0
       LEFT JOIN LATERAL (SELECT SUM(x.amount_cents - x.reversed_cents) AS paid FROM driver_transfers x JOIN payments p ON p.id = x.payment_id
                           WHERE x.trip_id = t.id AND p.kind IN ('fare', 'fare_extra')) tr ON true
      WHERE t.completed_at >= ($1::timestamp AT TIME ZONE '${TZ}') AND t.completed_at < ($2::timestamp AT TIME ZONE '${TZ}')
      ORDER BY t.completed_at`, [from, to]);
  const netFee = (x: { fee: number; charged: number; refunded: number }) =>
    Math.round(x.fee * (1 - Math.min(x.refunded, x.charged) / x.charged));

  const groups = new Map<string, FeeSummaryRow>();
  for (const x of rows) {
    const key = `${x.market}|${x.operator_code ?? ''}|${x.service_type}`;
    const g = groups.get(key) ?? { market: x.market, operator_code: x.operator_code, operator_name: x.operator_name ?? null, service_type: x.service_type, trips: 0, charged_cents: 0, refunded_cents: 0, fee_cents: 0, fee_net_cents: 0, paid_out_cents: 0 };
    g.trips += 1; g.charged_cents += x.charged; g.refunded_cents += x.refunded; g.fee_cents += x.fee; g.fee_net_cents += netFee(x); g.paid_out_cents += x.paid_out;
    groups.set(key, g);
  }
  const summary = [...groups.values()];
  const total = summary.reduce((s, g) => ({ trips: s.trips + g.trips, charged_cents: s.charged_cents + g.charged_cents, fee_cents: s.fee_cents + g.fee_cents, fee_net_cents: s.fee_net_cents + g.fee_net_cents }),
    { trips: 0, charged_cents: 0, fee_cents: 0, fee_net_cents: 0 });
  const detail: Report = {
    title: `Frais de plateforme TransPo / TransPo platform fees ${label}`,
    period: label,
    columns: ['trip_id', 'completed_at', 'market', 'operator', 'service', 'charged', 'refunded', 'platform_fee', 'platform_fee_after_refunds', 'paid_to_driver'],
    rows: rows.map((x) => [x.id, x.completed_at, x.market, x.operator_name ?? x.operator_code ?? '', x.service_type, money(x.charged), money(x.refunded), money(x.fee), money(netFee(x)), money(x.paid_out)]),
    warnings: [],
  };
  return { period: label, summary, total, detail };
}
