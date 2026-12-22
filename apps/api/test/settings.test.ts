// Business settings in the admin portal (Paramètres): GST/QST mode per market and per driver, fees,
// brand, operator, tariffs, and the change log. Uses its own test jurisdiction CA-QC-ZTEST so other
// test files (which share the database and run in parallel) never see these settings.
// Ids: 8a-series. Staff sign in by email. Needs DATABASE_URL (migrated + seeded).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { presets, quote, type Quote } from '@transpo/pricing';
import { buildApp, createPool, type RouteProvider } from '../src/app';
import { FakeGateway } from '../src/payments/fake-gateway';
import { PaymentsService } from '../src/payments/service';
import { QuebecReports } from '../src/quebec/reports';
import { Repo } from '../src/repo';
import { staffLogin } from './staff-login';

const url = process.env.DATABASE_URL;
const fixedRoute: RouteProvider = { async route() { return { distance_m: 6_000, duration_s: 720 }; } };
const ADMIN = '10000000-0000-0000-0000-0000000008a1';
const REVIEWER = '10000000-0000-0000-0000-0000000008a2';
const RIDER = '10000000-0000-0000-0000-0000000008a3';
const DRIVER_USERS = ['10000000-0000-0000-0000-0000000008a4', '10000000-0000-0000-0000-0000000008a5'] as const;
const DRIVERS = ['20000000-0000-0000-0000-0000000008a1', '20000000-0000-0000-0000-0000000008a2'] as const;
const EMAILS = { admin: 'settings-admin@transpo.test', reviewer: 'settings-reviewer@transpo.test' };
const MARKET = 'CA-QC-ZTEST';
// A trip far from every real city, completed in a past quarter so period reports in other tests skip it.
const DONE_AT = '2020-02-15T15:00:00-05:00';

describe.skipIf(!url)('admin settings (PostGIS)', () => {
  const db = createPool(url);
  const app = buildApp({
    db, routes: fixedRoute, payments: null,
    auth: { secret: 'test-secret-test-secret-test-secret-1234', sender: { async send() {} }, exposeCodes: true },
  });
  const repo = new Repo(db);
  const svc = new PaymentsService(db, {
    gateway: new FakeGateway(), taxRemitter: 'driver', quebecTaxRemitter: 'driver',
    driverReturnUrl: 'x://p', driverRefreshUrl: 'x://p',
    platform: { name: 'TransPo Inc.', gst_hst_number: '111111111RT0001', qst_number: '1111111111TQ0001' },
    marketFor: (id) => repo.marketById(id),
    marketForDriver: async () => repo.marketForChain(await repo.chainForCode(MARKET), new Date()),
  }, async () => { throw new Error('not used'); });
  const h: Record<'admin' | 'reviewer', Record<string, string>> = { admin: {}, reviewer: {} };
  const put = (path: string, payload: object, who: 'admin' | 'reviewer' = 'admin') => app.inject({ method: 'PUT', url: path, payload, headers: h[who] });
  const get = (path: string) => app.inject({ method: 'GET', url: path, headers: h.admin });
  let ids: { j: string; tariff: string; tax: string };
  let taxiQuote: Quote;

  async function cleanup() {
    const trips = `SELECT id FROM trips WHERE customer_id = '${RIDER}'`;
    await db.query(`DELETE FROM driver_transfers WHERE trip_id IN (${trips})`);
    await db.query(`DELETE FROM payments WHERE trip_id IN (${trips})`);
    await db.query(`DELETE FROM receipts WHERE trip_id IN (${trips})`);
    await db.query(`DELETE FROM trips WHERE customer_id = $1`, [RIDER]);
    await db.query(`DELETE FROM drivers WHERE id = ANY($1)`, [[...DRIVERS]]);
    await db.query(`DELETE FROM settings_changes WHERE target = $1 OR target LIKE $1 || '/%' OR target = ANY($2)`, [MARKET, [...DRIVERS]]);
    await db.query(`DELETE FROM market_settings WHERE jurisdiction_id = (SELECT id FROM jurisdictions WHERE code = $1)`, [MARKET]);
    await db.query(`DELETE FROM tariff_profiles WHERE jurisdiction_id = (SELECT id FROM jurisdictions WHERE code = $1)`, [MARKET]);
  }

  async function signIn(email: string) {
    const tok = (await staffLogin(app, db, email)).json();
    return { authorization: `Bearer ${tok.access_token}` };
  }

  /** A completed, paid Quebec taxi trip in the test market, driven by `driver`. */
  async function trip(driver: string) {
    const m = (await db.query(
      `SELECT m.id FROM market_settings m WHERE m.jurisdiction_id = $1 ORDER BY version DESC LIMIT 1`, [ids.j])).rows[0];
    const t = (await db.query(
      `INSERT INTO trips (service_type, operator_type, customer_id, driver_id, jurisdiction_id, tariff_id, tax_profile_id, pickup_point, dropoff_point,
                          status, quote, charged_cents, distance_m, requested_at, completed_at, market_setting_id)
       VALUES ('taxi', 'taxi', $1, $2, $3, $4, $5, ST_SetSRID(ST_MakePoint(-78.001, 53.001), 4326), ST_SetSRID(ST_MakePoint(-78.002, 53.002), 4326),
               'completed', $6, $7, 6000, $8, $8, $9) RETURNING id`,
      [RIDER, driver, ids.j, ids.tariff, ids.tax, taxiQuote, taxiQuote.total_cents, DONE_AT, m.id])).rows[0];
    return t.id as string;
  }
  const frozen = async (id: string) => (await db.query(`SELECT tax_remitter FROM trips WHERE id = $1`, [id])).rows[0].tax_remitter;

  beforeAll(async () => {
    await db.query(
      `INSERT INTO jurisdictions (code, level, name, timezone, boundary, parent_id)
       SELECT $1, 'municipality', 'Ville test (paramètres)', 'America/Toronto',
              ST_Multi(ST_MakeEnvelope(-78.01, 52.99, -77.99, 53.01, 4326)), id FROM jurisdictions WHERE code = 'CA-QC'
       ON CONFLICT (code) DO NOTHING`, [MARKET]);
    await cleanup();
    const j = (await db.query(`SELECT id FROM jurisdictions WHERE code = $1`, [MARKET])).rows[0].id;
    const qc = (await db.query(
      `SELECT (SELECT id FROM tariff_profiles t WHERE t.jurisdiction_id = q.id AND service_type = 'taxi' ORDER BY version DESC LIMIT 1) AS tariff,
              (SELECT id FROM tax_profiles x WHERE x.jurisdiction_id = q.id ORDER BY version DESC LIMIT 1) AS tax
         FROM jurisdictions q WHERE code = 'CA-QC'`)).rows[0];
    ids = { j, tariff: qc.tariff, tax: qc.tax };
    taxiQuote = quote(presets.CTQ_DAY, presets.QC_TAX, {
      service_type: 'taxi', operator_type: 'taxi', distance_m: 6000, wait_seconds: 120, platform_fee_rate: 0.25,
    });
    // A parcel tariff of the test market's own, to edit.
    await db.query(
      `INSERT INTO tariff_profiles (jurisdiction_id, service_type, period, window_start, window_end, base_fare_cents, per_km_cents, per_min_wait_cents,
                                    min_fare_cents, max_surge_multiplier, version, effective_from)
       VALUES ($1, 'parcel', 'all_day', '00:00', '23:59', 350, 100, 0, 450, 2.0, 1, '2020-01-01'),
              ($1, 'taxi', 'all_day', '00:00', '23:59', 410, 205, 77, 0, 1.0, 1, '2020-01-01')`, [j]);
    await db.query(`INSERT INTO users (id, email, full_name) VALUES ($1, $3, 'Sam Admin'), ($2, $4, 'Rita Reviewer') ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email, full_name = EXCLUDED.full_name`,
      [ADMIN, REVIEWER, EMAILS.admin, EMAILS.reviewer]);
    await db.query(`INSERT INTO staff_members (user_id, staff_role) VALUES ($1, 'admin'), ($2, 'reviewer') ON CONFLICT (user_id) DO UPDATE SET staff_role = EXCLUDED.staff_role`, [ADMIN, REVIEWER]);
    await db.query(`INSERT INTO users (id, full_name) VALUES ($1, 'Rider Test'), ($2, 'Alex Agent'), ($3, 'Dana Direct') ON CONFLICT (id) DO NOTHING`, [RIDER, ...DRIVER_USERS]);
    for (let i = 0; i < 2; i++) {
      await db.query(`INSERT INTO drivers (id, user_id, driver_class, status, home_jurisdiction_id, gst_hst_number, qst_number)
                      VALUES ($1, $2, 'taxi_and_delivery', 'approved', $3, '123456789RT0001', '1234567890TQ0001')`, [DRIVERS[i]!, DRIVER_USERS[i]!, j]);
    }
    h.admin = await signIn(EMAILS.admin);
    h.reviewer = await signIn(EMAILS.reviewer);
  });
  afterAll(async () => {
    await cleanup();
    await app.close();
    await db.end();
  });

  it('starts a market, and only admin staff can change settings', async () => {
    const before = (await get('/v1/admin/markets')).json();
    expect(before.available_jurisdictions.some((x: any) => x.code === MARKET)).toBe(true);
    expect(before.tax_defaults).toEqual({ quebec: 'driver', other: 'driver' });
    const created = await app.inject({ method: 'POST', url: '/v1/admin/markets', payload: { jurisdiction_code: MARKET, reason: 'test' }, headers: h.admin });
    expect(created.statusCode).toBe(201);
    expect((await app.inject({ method: 'POST', url: '/v1/admin/markets', payload: { jurisdiction_code: MARKET }, headers: h.admin })).statusCode).toBe(409);
    const m = (await get('/v1/admin/markets')).json().markets.find((x: any) => x.market === MARKET);
    // Nothing set: the environment default applies, as before the setting existed.
    expect(m.tax).toEqual({ remitter: null, default_remitter: 'driver', in_force: 'driver', fee_tax: true });
    expect(m.brand.name).toBe('TransPo');
    // Reviewers can read but not change.
    expect((await put(`/v1/admin/markets/${MARKET}`, { tax: { remitter: 'agent' } }, 'reviewer')).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/v1/admin/markets', headers: h.reviewer })).statusCode).toBe(200);
  });

  it('switches GST/QST per market and per driver; each trip keeps the mode it was settled under', async () => {
    // Option A: TransPo remits for the drivers.
    const r = await put(`/v1/admin/markets/${MARKET}`, { tax: { remitter: 'agent' }, reason: 'entente Revenu Québec' });
    expect(r.statusCode).toBe(200);
    expect(r.json().changed).toEqual(['tax']);
    expect((await put(`/v1/admin/markets/${MARKET}`, { tax: { remitter: 'agent' } })).json().unchanged).toBe(true);
    expect((await put(`/v1/admin/markets/${MARKET}`, { tax: { remitter: 'nobody' } })).statusCode).toBe(400);

    const a = await trip(DRIVERS[0]);
    await svc.issueReceipt(a);
    expect(await frozen(a)).toBe('agent');
    const ra = await svc.receipt(a);
    expect(ra).toMatchObject({ tax_remitter: 'agent', supplier: { name: 'Alex Agent' } });

    // Option B: back to "driver remits". The earlier trip keeps 'agent'.
    await put(`/v1/admin/markets/${MARKET}`, { tax: { remitter: 'driver' } });
    const b = await trip(DRIVERS[1]);
    await svc.issueReceipt(b);
    expect(await frozen(b)).toBe('driver');
    expect(await frozen(a)).toBe('agent');

    // One driver's exception wins over the market.
    expect((await put(`/v1/admin/drivers/${DRIVERS[0]}/tax-remitter`, { tax_remitter: 'platform', reason: 'test' })).statusCode).toBe(200);
    const c = await trip(DRIVERS[0]);
    await svc.issueReceipt(c);
    expect(await frozen(c)).toBe('platform');
    expect((await svc.receipt(c))!.supplier).toMatchObject({ name: 'TransPo Inc.', qst_number: '1111111111TQ0001' });
    expect(await svc.driverTaxRemitter(DRIVERS[0])).toEqual({ tax_remitter: 'platform', source: 'driver' });
    expect(await svc.driverTaxRemitter(DRIVERS[1])).toEqual({ tax_remitter: 'driver', source: 'market' });
    expect((await svc.payoutStatus(DRIVERS[1])).tax_remitter).toBe('driver');
    await put(`/v1/admin/drivers/${DRIVERS[0]}/tax-remitter`, { tax_remitter: null });
    expect(await svc.driverTaxRemitter(DRIVERS[0])).toEqual({ tax_remitter: 'driver', source: 'market' });

    // Back to the environment default.
    await put(`/v1/admin/markets/${MARKET}`, { tax: { remitter: null } });
    expect((await get('/v1/admin/markets')).json().markets.find((x: any) => x.market === MARKET).tax.remitter).toBeNull();
  });

  it('driver statements split the tax TransPo remitted from the tax paid out to drivers', async () => {
    // One transfer per mode, as PaymentsService records them.
    const rows = (await db.query(`SELECT id, driver_id, tax_remitter FROM trips WHERE customer_id = $1 ORDER BY requested_at, tax_remitter`, [RIDER])).rows;
    for (const t of rows) {
      const p = (await db.query(`INSERT INTO payments (trip_id, kind, status, authorized_cents, captured_cents) VALUES ($1, 'fare', 'captured', 3000, 3000) RETURNING id`, [t.id])).rows[0];
      const tax = { gst: 100, qst: 200 };
      const passed = t.tax_remitter === 'driver' ? tax.gst + tax.qst : 0;
      await db.query(`INSERT INTO driver_transfers (payment_id, trip_id, driver_id, amount_cents, breakdown) VALUES ($1, $2, $3, $4, $5)`,
        [p.id, t.id, t.driver_id, 2000 + passed, { net_cents: 2000, tax_cents: passed, platform_fee_cents: 500, fare_gst_cents: tax.gst, fare_qst_cents: tax.qst, tax_remitter: t.tax_remitter }]);
    }
    const r = await new QuebecReports(db, { operatorId: null }).driverTaxStatements('2020-Q1');
    const col = (n: string) => r.columns.indexOf(n);
    const alex = r.rows.find((x) => x[0] === 'Alex Agent')!;
    const dana = r.rows.find((x) => x[0] === 'Dana Direct')!;
    // Alex: one 'agent' trip (TransPo remitted) and one 'platform' trip (TransPo's own sale, left out).
    expect(alex[col('courses')]).toBe(1);
    expect(alex[col('montant_remis_a_revenu_quebec')]).toBe('3.00');
    expect(alex[col('tps_tvq_versees_au_chauffeur_a_remettre_par_lui')]).toBe('0.00');
    expect(dana[col('montant_remis_a_revenu_quebec')]).toBe('0.00');
    expect(dana[col('tps_tvq_versees_au_chauffeur_a_remettre_par_lui')]).toBe('3.00');
    expect(dana[col('qui_remet')]).toBe('chauffeur remet');
    expect(r.warnings.join()).toMatch(/1 course\(s\) réglée\(s\) avec TransPo comme fournisseur/);
  });

  it('changes fees, brand and receipt options as a new version, with validation', async () => {
    expect((await put(`/v1/admin/markets/${MARKET}`, { brand: { name: 'Pro Taxi Test', tagline_fr: null, tagline_en: null, powered_by: true, logo_url: null, color: 'jaune' } })).statusCode).toBe(400);
    expect((await put(`/v1/admin/markets/${MARKET}`, { platform_fee: { taxi: { rate: 25, flat_cents: 0 }, parcel: { rate: 0.25, flat_cents: 0 } } })).statusCode).toBe(400);
    const r = await put(`/v1/admin/markets/${MARKET}`, {
      platform_fee: { taxi: { rate: 0.25, flat_cents: 0 }, parcel: { rate: 0.2, flat_cents: 100 } },
      brand: { name: 'Pro Taxi Test', tagline_fr: 'Le taxi test', tagline_en: null, powered_by: true, logo_url: null, color: '#F2B705' },
      receipt: { show_operator: true },
      reason: 'lancement',
    });
    expect(r.statusCode).toBe(200);
    expect(r.json().changed.sort()).toEqual(['brand', 'platform_fee', 'receipt']);
    const brand = (await app.inject({ method: 'GET', url: `/v1/brand?market=${MARKET}` })).json();
    expect(brand).toMatchObject({ name: 'Pro Taxi Test', powered_by_fr: 'Propulsé par TransPo' });
    // Express parcels: 30 % by default, editable per market (0 to 100 %), logged.
    expect((await get('/v1/admin/markets')).json().markets.find((m: any) => m.market === MARKET).parcel).toEqual({ express_rate: 0.3 });
    expect((await put(`/v1/admin/markets/${MARKET}`, { parcel: { express_rate: 30 } })).statusCode).toBe(400);
    const ex = await put(`/v1/admin/markets/${MARKET}`, { parcel: { express_rate: 0.4 }, reason: 'express plus cher' });
    expect(ex.json()).toMatchObject({ changed: ['parcel'], parcel: { express_rate: 0.4 } });
    const m = await repo.marketForChain(await repo.chainForCode(MARKET), new Date());
    expect(m.parcel.express_rate).toBe(0.4);
    expect((await db.query(`SELECT after FROM settings_changes WHERE area = 'parcel' AND target = $1`, [MARKET])).rows[0].after).toEqual({ express_rate: 0.4 });
    // Rider "driver nearby" alert: 400 m by default, 100 to 1500 m, logged.
    expect((await get('/v1/admin/markets')).json().markets.find((m: any) => m.market === MARKET).rider_alerts).toEqual({ nearby_m: 400 });
    expect((await put(`/v1/admin/markets/${MARKET}`, { rider_alerts: { nearby_m: 50 } })).statusCode).toBe(400);
    expect((await put(`/v1/admin/markets/${MARKET}`, { rider_alerts: { nearby_m: 5000 } })).statusCode).toBe(400);
    const near = await put(`/v1/admin/markets/${MARKET}`, { rider_alerts: { nearby_m: 300 }, reason: 'plus près' });
    expect(near.json()).toMatchObject({ changed: ['rider_alerts'], rider_alerts: { nearby_m: 300 } });
    expect((await db.query(`SELECT after FROM settings_changes WHERE area = 'rider_alerts' AND target = $1`, [MARKET])).rows[0].after).toEqual({ nearby_m: 300 });
    // Live dispatch: 20 s per driver, chaining with no distance limit, no out-of-city charge until staff set one.
    expect((await get('/v1/admin/markets')).json().markets.find((m: any) => m.market === MARKET).dispatch)
      .toEqual({ offer_timeout_sec: 40, chain_enabled: true, chain_radius_m: null, out_of_city_cents: null });
    expect((await put(`/v1/admin/markets/${MARKET}`, { dispatch: { offer_timeout_sec: 5 } })).statusCode).toBe(400);
    expect((await put(`/v1/admin/markets/${MARKET}`, { dispatch: { chain_radius_m: 90_000 } })).statusCode).toBe(400);
    expect((await put(`/v1/admin/markets/${MARKET}`, { dispatch: { out_of_city_cents: -1 } })).statusCode).toBe(400);
    const disp = await put(`/v1/admin/markets/${MARKET}`, { dispatch: { offer_timeout_sec: 25, chain_radius_m: 1000, out_of_city_cents: 750 }, reason: 'plus de temps' });
    expect(disp.json()).toMatchObject({ changed: ['dispatch'], dispatch: { offer_timeout_sec: 25, chain_enabled: true, chain_radius_m: 1000, out_of_city_cents: 750 } });
    expect((await put(`/v1/admin/markets/${MARKET}`, { dispatch: { chain_enabled: false, chain_radius_m: null, out_of_city_cents: null } })).json().dispatch)
      .toEqual({ offer_timeout_sec: 25, chain_enabled: false, chain_radius_m: null, out_of_city_cents: null });
    expect((await db.query(`SELECT after FROM settings_changes WHERE area = 'dispatch' AND target = $1 ORDER BY changed_at`, [MARKET])).rows[0].after)
      .toEqual({ offer_timeout_sec: 25, chain_enabled: true, chain_radius_m: 1000, out_of_city_cents: 750 });
    // Pickup timing: late at 12 then 15 min, 5-min no-show wait; second level can't come before the first.
    expect((await get('/v1/admin/markets')).json().markets.find((m: any) => m.market === MARKET).pickup_rules)
      .toEqual({ delay_warn_min: 12, delay_alert_min: 15, no_show_wait_min: 5 });
    expect((await put(`/v1/admin/markets/${MARKET}`, { pickup_rules: { delay_warn_min: 15, delay_alert_min: 12, no_show_wait_min: 5 } })).statusCode).toBe(400);
    expect((await put(`/v1/admin/markets/${MARKET}`, { pickup_rules: { delay_warn_min: 12, delay_alert_min: 15, no_show_wait_min: 0 } })).statusCode).toBe(400);
    const pr = await put(`/v1/admin/markets/${MARKET}`, { pickup_rules: { delay_warn_min: 10, delay_alert_min: 14, no_show_wait_min: 4 }, reason: 'hiver' });
    expect(pr.json()).toMatchObject({ changed: ['pickup_rules'], pickup_rules: { delay_warn_min: 10, delay_alert_min: 14, no_show_wait_min: 4 } });
    expect((await db.query(`SELECT after FROM settings_changes WHERE area = 'pickup_rules' AND target = $1`, [MARKET])).rows[0].after)
      .toEqual({ delay_warn_min: 10, delay_alert_min: 14, no_show_wait_min: 4 });
    // The older fees endpoint still works and is logged too.
    expect((await put(`/v1/admin/markets/${MARKET}/fees`, { taxi: { rate: 0.2, flat_cents: 0 }, parcel: { rate: 0.2, flat_cents: 100 } })).statusCode).toBe(200);
  });

  it('edits tariffs as a new version and keeps taxis off dynamic pricing', async () => {
    const list = (await get('/v1/admin/tariffs')).json();
    const parcel = list.find((t: any) => t.jurisdiction_code === MARKET && t.service_type === 'parcel');
    const taxi = list.find((t: any) => t.jurisdiction_code === MARKET && t.service_type === 'taxi');
    expect(parcel).toMatchObject({ min_fare_cents: 450, max_surge_multiplier: 2, version: 1 });
    const edit = { base_fare_cents: 350, per_km_cents: 110, per_min_wait_cents: 0, min_fare_cents: 500, multiplier: 1, max_surge_multiplier: 1.8 };
    const surge = await put(`/v1/admin/tariffs/${taxi.id}`, { ...edit, base_fare_cents: 410, min_fare_cents: 0, max_surge_multiplier: 1.5 });
    expect(surge.statusCode).toBe(400);
    expect(surge.json().errors.join()).toMatch(/pas de tarification dynamique/);
    const ok = await put(`/v1/admin/tariffs/${parcel.id}`, { ...edit, reason: 'nouveau prix' });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().version).toBe(2);
    // Editing the old version again is refused: someone already changed it.
    expect((await put(`/v1/admin/tariffs/${parcel.id}`, edit)).statusCode).toBe(409);
    const after = (await get('/v1/admin/tariffs')).json().find((t: any) => t.jurisdiction_code === MARKET && t.service_type === 'parcel');
    expect(after).toMatchObject({ id: ok.json().id, min_fare_cents: 500, per_km_cents: 110, max_surge_multiplier: 1.8, version: 2 });
  });

  it('adds a taxi/delivery operator from the portal, puts it in a market, shows its legal name', async () => {
    const post = (payload: object) => app.inject({ method: 'POST', url: '/v1/admin/operators', payload, headers: h.admin });
    const body = {
      legal_name: 'Livraisons Ztest Inc.', display_name: 'Ztest Livraison', address: '1 rue Test, Gatineau (Québec)',
      gst_hst_number: '123456789 RT 0001', qst_number: '1234567890TQ0001', neq: '', ctq_number: '', logo_url: '',
      services: ['taxi', 'parcel'], markets: [MARKET], reason: 'nouvel exploitant',
    };
    let code = '';
    try {
      expect((await post({ ...body, markets: ['CA-NOWHERE'] })).statusCode).toBe(400);
      const res = await post(body);
      expect(res.statusCode).toBe(201);
      code = res.json().code;
      expect(res.json()).toMatchObject({ legal_name: 'Livraisons Ztest Inc.', gst_hst_number: '123456789RT0001', address: '1 rue Test, Gatineau (Québec)', logo_url: null });
      // The same legal name twice is refused (double click).
      expect((await post(body)).statusCode).toBe(409);

      const list = (await get('/v1/admin/operators')).json();
      expect(list.operators.find((o: any) => o.code === code).markets).toEqual([expect.objectContaining({ market: MARKET, taxi: true, parcel: true })]);
      let m = await repo.marketForChain(await repo.chainForCode(MARKET), new Date());
      expect(m.operator?.legal_name).toBe('Livraisons Ztest Inc.');
      expect(m.parcel_operator?.address).toBe('1 rue Test, Gatineau (Québec)');

      // Deliveries only: it leaves the taxi side of the market.
      const upd = await put(`/v1/admin/operators/${code}`, { ...body, services: ['parcel'], markets: undefined });
      expect(upd.statusCode).toBe(200);
      m = await repo.marketForChain(await repo.chainForCode(MARKET), new Date());
      expect(m.operator).toBeNull();
      expect(m.parcel_operator?.code).toBe(code);
      const log = (await get(`/v1/admin/settings/changes?target=${MARKET}`)).json().changes.filter((c: any) => c.area === 'operator');
      expect(log[0]).toMatchObject({ before: { taxi: code, parcel: code }, after: { taxi: null, parcel: code } });
    } finally {
      if (code) {
        await db.query(`UPDATE market_settings SET operator_code = NULL WHERE operator_code = $1`, [code]);
        await db.query(`UPDATE market_settings SET parcel_operator_code = NULL WHERE parcel_operator_code = $1`, [code]);
        await db.query(`DELETE FROM settings_changes WHERE target = $1`, [code]);
        await db.query(`DELETE FROM operators WHERE code = $1`, [code]);
      }
    }
  });

  it('edits the operator and logs every change with who and why', async () => {
    await db.query(`INSERT INTO operators (code, legal_name, display_name) VALUES ('ZTEST_OP', 'Taxi Test Inc.', 'Taxi Test') ON CONFLICT (code) DO NOTHING`);
    try {
      const body = { legal_name: 'Taxi Test Inc.', display_name: 'Taxi Test', gst_hst_number: '123456789RT0001', qst_number: 'bad', neq: '', ctq_number: '' };
      expect((await put('/v1/admin/operators/ZTEST_OP', body)).statusCode).toBe(400);
      const ok = await put('/v1/admin/operators/ZTEST_OP', { ...body, qst_number: '1234567890 TQ 0001', neq: '1170000000', reason: 'numéros reçus' });
      expect(ok.statusCode).toBe(200);
      expect(ok.json()).toMatchObject({ qst_number: '1234567890TQ0001', neq: '1170000000', ctq_number: null });
      const op = (await get('/v1/admin/settings/changes?target=ZTEST_OP')).json().changes;
      expect(op[0]).toMatchObject({ area: 'operator', changed_by_name: 'Sam Admin', reason: 'numéros reçus' });
    } finally {
      await db.query(`DELETE FROM settings_changes WHERE target = 'ZTEST_OP'`);
      await db.query(`DELETE FROM operators WHERE code = 'ZTEST_OP'`);
    }

    const log = (await get(`/v1/admin/settings/changes?target=${MARKET}`)).json().changes;
    const areas = log.map((c: any) => c.area);
    expect(areas).toEqual(expect.arrayContaining(['market', 'tax', 'platform_fee', 'brand', 'receipt', 'tariff']));
    const tax = log.filter((c: any) => c.area === 'tax').reverse();
    expect(tax[0]).toMatchObject({ before: {}, after: { remitter: 'agent' }, reason: 'entente Revenu Québec', changed_by: ADMIN, changed_by_name: 'Sam Admin' });
    const driverLog = (await get(`/v1/admin/settings/changes?target=${DRIVERS[0]}`)).json().changes;
    expect(driverLog.map((c: any) => c.after.tax_remitter)).toEqual([null, 'platform']);
  });
});
