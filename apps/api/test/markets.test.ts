// Markets: Pro Taxi branding and TransPo's per-market platform fee (staff id ...7a1, phones +1819555073x). Needs DATABASE_URL (migrated + seeded).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, createPool, type RouteProvider } from '../src/app';
import { otpText } from '../src/auth';
import { recipientText } from '../src/parcels';

const url = process.env.DATABASE_URL;
const fixedRoute: RouteProvider = { async route() { return { distance_m: 6_000, duration_s: 720 }; } };
const HULL = { lat: 45.4285, lng: -75.7135 };
const GATINEAU_NORTH = { lat: 45.4765, lng: -75.7013 };
const OTTAWA = { lat: 45.4215, lng: -75.6972 };
const OTTAWA_EAST = { lat: 45.4312, lng: -75.6500 };
const STAFF = '10000000-0000-0000-0000-0000000007a1';
const STAFF_EMAIL = 'markets-staff@transpo.test';

describe('branded texts', () => {
  it('sign-in and parcel texts carry the market brand', () => {
    expect(otpText({ code: '123456', locale: 'fr-CA', brand: 'Pro Taxi' })).toBe('Votre code Pro Taxi est 123456. Il expire dans 10 minutes.');
    expect(otpText({ code: '123456', locale: 'en-CA' })).toBe('Your TransPo code is 123456. It expires in 10 minutes.');
    expect(recipientText({ sender: 'Marie Tremblay', url: 'https://t/x', brand: 'Pro Taxi' })).toMatch(/^Pro Taxi : Marie vous envoie un colis\./);
  });
});

describe.skipIf(!url)('markets: brand and platform fee (PostGIS)', () => {
  const db = createPool(url);
  const sent: { destination: string; brand?: string }[] = [];
  const app = buildApp({
    db, routes: fixedRoute, payments: null,
    auth: { secret: 'test-secret-test-secret-test-secret-1234', sender: { async send(m) { sent.push(m); } }, exposeCodes: true },
  });
  let staff: Record<string, string> = {};

  beforeAll(async () => {
    await db.query(`INSERT INTO users (id, email, full_name) VALUES ($1, $2, 'Markets Staff') ON CONFLICT (id) DO NOTHING`, [STAFF, STAFF_EMAIL]);
    await db.query(`INSERT INTO staff_members (user_id, staff_role) VALUES ($1, 'admin') ON CONFLICT DO NOTHING`, [STAFF]);
    await db.query(`DELETE FROM otp_challenges WHERE destination = $1`, [STAFF_EMAIL]);
    const start = (await app.inject({ method: 'POST', url: '/v1/auth/otp/start', payload: { email: STAFF_EMAIL, role: 'admin' } })).json();
    const tok = (await app.inject({ method: 'POST', url: '/v1/auth/otp/verify', payload: { challenge_id: start.challenge_id, code: start.dev_code } })).json();
    staff = { authorization: `Bearer ${tok.access_token}` };
  });
  afterAll(async () => {
    await db.query(`DELETE FROM settings_changes WHERE changed_by = $1`, [STAFF]);
    await db.query(`DELETE FROM market_settings WHERE version > 1 AND jurisdiction_id = (SELECT id FROM jurisdictions WHERE code = 'CA-QC')`);
    await app.close();
    await db.end();
  });

  it('shows Pro Taxi, powered by TransPo, in Quebec and TransPo elsewhere', async () => {
    const qc = (await app.inject({ method: 'GET', url: `/v1/brand?lat=${HULL.lat}&lng=${HULL.lng}` })).json();
    expect(qc).toMatchObject({ market: 'CA-QC', name: 'Pro Taxi', powered_by: true, powered_by_fr: 'Propulsé par TransPo', powered_by_en: 'Powered by TransPo', operator_name: 'Pro Taxi' });
    expect(qc.platform_fee).toBeUndefined();
    const byCode = (await app.inject({ method: 'GET', url: '/v1/brand?market=CA-QC-GATINEAU' })).json();
    expect(byCode.name).toBe('Pro Taxi');
    const on = (await app.inject({ method: 'GET', url: `/v1/brand?lat=${OTTAWA.lat}&lng=${OTTAWA.lng}` })).json();
    expect(on).toMatchObject({ name: 'TransPo', powered_by_fr: null, operator_name: null });
    expect((await app.inject({ method: 'GET', url: '/v1/brand' })).json().name).toBe('TransPo');
  });

  it('prices the Quebec market fee into quotes, never into the rider total', async () => {
    const q = (await app.inject({ method: 'POST', url: '/v1/quotes', payload: { service_type: 'taxi', pickup: HULL, dropoff: GATINEAU_NORTH } })).json();
    expect(q.brand.name).toBe('Pro Taxi');
    const e = q.estimate;
    expect(e.driver_payout).toMatchObject({ platform_fee_rate: 0.25, platform_fee_flat_cents: 0, platform_fee_cents: Math.round(e.fare_cents * 0.25) });
    expect(e.total_cents).toBe(e.total_before_tip_cents + e.tip_cents);
    const parcel = (await app.inject({ method: 'POST', url: '/v1/quotes', payload: { service_type: 'parcel', pickup: HULL, dropoff: GATINEAU_NORTH, parcel: { size: 'small', weight_kg: 1 } } })).json();
    expect(parcel.estimate.driver_payout.platform_fee_rate).toBe(0.25);
    // Ottawa has no market row: TransPo, PLATFORM_FEE_RATE (unset here, so 0).
    const on = (await app.inject({ method: 'POST', url: '/v1/quotes', payload: { service_type: 'parcel', pickup: OTTAWA, dropoff: OTTAWA_EAST, parcel: { size: 'small', weight_kg: 1 } } })).json();
    expect(on.brand.name).toBe('TransPo');
    expect(on.estimate.driver_payout.platform_fee_cents).toBe(0);
  });

  it('staff see the markets and can change the fees', async () => {
    const res = await app.inject({ method: 'GET', url: '/v1/admin/markets', headers: staff });
    expect(res.body).toContain('markets');
    const list = res.json();
    const qc = list.markets.find((m: any) => m.market === 'CA-QC');
    expect(qc.platform_fee).toMatchObject({ taxi: { rate: 0.25, flat_cents: 0 }, parcel: { rate: 0.25, flat_cents: 0 }, placeholder: false });
    expect(qc.operator.code).toBe('PRO_TAXI');
    const bad = await app.inject({ method: 'PUT', url: '/v1/admin/markets/CA-QC/fees', headers: staff, payload: { taxi: { rate: 2, flat_cents: 0 }, parcel: { rate: 0.2, flat_cents: 0 } } });
    expect(bad.statusCode).toBe(400);
    expect((await app.inject({ method: 'PUT', url: '/v1/admin/markets/CA-XX/fees', headers: staff, payload: { taxi: { rate: 0.1, flat_cents: 0 }, parcel: { rate: 0.1, flat_cents: 0 } } })).statusCode).toBe(404);
    const put = await app.inject({ method: 'PUT', url: '/v1/admin/markets/CA-QC/fees', headers: staff, payload: { taxi: { rate: 0.08, flat_cents: 50 }, parcel: { rate: 0.15, flat_cents: 0 } } });
    expect(put.statusCode).toBe(200);
    expect(put.json().version).toBe(qc.version + 1);
    const q = (await app.inject({ method: 'POST', url: '/v1/quotes', payload: { service_type: 'taxi', pickup: HULL, dropoff: GATINEAU_NORTH } })).json();
    expect(q.estimate.driver_payout.platform_fee_cents).toBe(Math.round(q.estimate.fare_cents * 0.08) + 50);
    const after = (await app.inject({ method: 'GET', url: '/v1/admin/markets', headers: staff })).json();
    expect(after.markets.find((m: any) => m.market === 'CA-QC').platform_fee.taxi).toEqual({ rate: 0.08, flat_cents: 50 });
    // The brand stays with the new version.
    expect((await app.inject({ method: 'GET', url: '/v1/brand?market=CA-QC' })).json().name).toBe('Pro Taxi');
    await db.query(`DELETE FROM market_settings WHERE id = $1`, [put.json().id]);
  });

  it('sign-in texts from the Quebec rider app say Pro Taxi', async () => {
    const phone = '+18195550731';
    await db.query(`DELETE FROM otp_challenges WHERE destination = $1`, [phone]);
    await app.inject({ method: 'POST', url: '/v1/auth/otp/start', payload: { phone, role: 'rider', market: 'CA-QC' } });
    expect(sent.find((m) => m.destination === phone)?.brand).toBe('Pro Taxi');
  });
});
