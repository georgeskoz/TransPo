// Driver app Preferences (accept cash, minimum customer rating honoured by dispatch) and Earnings extras
// (hours online, customer fare breakdown). Needs DATABASE_URL (migrated + seeded). Ids 9aX, phones +1819555095x.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, createPool, type RouteProvider } from '../src/app';
import { Dispatcher } from '../src/live/dispatcher';

const url = process.env.DATABASE_URL;
const fixedRoute: RouteProvider = { async route() { return { distance_m: 5_000, duration_s: 600 }; } };

const U = { driver: '10000000-0000-0000-0000-0000000009a1', other: '10000000-0000-0000-0000-0000000009a2', rider: '10000000-0000-0000-0000-0000000009a3' };
const DRIVER = '20000000-0000-0000-0000-0000000009a1';
const OTHER = '20000000-0000-0000-0000-0000000009a2';
const TRIP = '30000000-0000-4000-8000-0000000009a1';
const RATED = (n: number) => `30000000-0000-4000-8000-0000000009b${n}`;
const PHONE = { driver: '+18195550951', other: '+18195550952', rider: '+18195550953' };

describe.skipIf(!url)('driver preferences and earnings extras (PostGIS)', () => {
  const db = createPool(url);
  const app = buildApp({ db, routes: fixedRoute, push: null, auth: { secret: 'test-secret-test-secret-test-secret-1234', sender: { async send() {} }, exposeCodes: true } });
  let driver = '';

  async function signIn(phone: string, role: 'rider' | 'driver') {
    const { challenge_id, dev_code } = (await app.inject({ method: 'POST', url: '/v1/auth/otp/start', payload: { phone, role } })).json();
    const res = await app.inject({ method: 'POST', url: '/v1/auth/otp/verify', payload: { challenge_id, code: dev_code } });
    return `Bearer ${res.json().access_token}`;
  }
  const call = (method: 'GET' | 'PUT', path: string, auth: string, payload?: object) => app.inject({ method, url: path, headers: { authorization: auth }, payload });

  async function cleanup() {
    await db.query(`DELETE FROM rider_ratings WHERE trip_id = ANY($1)`, [[0, 1, 2].map(RATED)]);
    await db.query(`DELETE FROM trips WHERE id = ANY($1)`, [[TRIP, ...[0, 1, 2].map(RATED)]]);
    await db.query(`DELETE FROM drivers WHERE id = ANY($1)`, [[DRIVER, OTHER]]);
    const ids = Object.values(U);
    await db.query(`DELETE FROM auth_sessions WHERE user_id = ANY($1)`, [ids]);
    await db.query(`DELETE FROM users WHERE id = ANY($1)`, [ids]);
    await db.query(`DELETE FROM otp_challenges WHERE destination = ANY($1)`, [Object.values(PHONE)]);
  }

  async function trip(id: string, status: string, quote: object | null, fee = 0) {
    const j = (await db.query(`SELECT id FROM jurisdictions WHERE code = 'CA-QC'`)).rows[0].id;
    const tariff = (await db.query(`SELECT id FROM tariff_profiles LIMIT 1`)).rows[0].id;
    const tax = (await db.query(`SELECT id FROM tax_profiles LIMIT 1`)).rows[0].id;
    await db.query(
      `INSERT INTO trips (id, service_type, customer_id, driver_id, jurisdiction_id, tariff_id, tax_profile_id, pickup_point, dropoff_point,
                          status, total_cents, requested_at, completed_at, final_quote, platform_fee_cents)
       VALUES ($1, 'taxi', $2, $3, $4, $5, $6, 'SRID=4326;POINT(-75.72 45.43)', 'SRID=4326;POINT(-75.70 45.44)', $7, 2000,
               now() - interval '1 hour', CASE WHEN $7 = 'completed' THEN now() - interval '30 minutes' END, $8, $9)`,
      [id, U.rider, DRIVER, j, tariff, tax, status, quote ? JSON.stringify(quote) : null, fee]);
  }

  beforeAll(async () => {
    await cleanup();
    await db.query(`INSERT INTO users (id, phone_e164, full_name) VALUES ($1, $4, 'Pat Prefs'), ($2, $5, 'Oli Other'), ($3, $6, 'Rae Rider')`,
      [U.driver, U.other, U.rider, PHONE.driver, PHONE.other, PHONE.rider]);
    await db.query(`INSERT INTO drivers (id, user_id, driver_class, status, active_mode, taxi_approved) VALUES ($1, $2, 'taxi_and_delivery', 'approved', 'offline', true), ($3, $4, 'delivery_only', 'approved', 'offline', false)`,
      [DRIVER, U.driver, OTHER, U.other]);
    driver = await signIn(PHONE.driver, 'driver');
  });
  afterAll(async () => { await cleanup(); await app.close(); await db.end(); });

  it('saves accept cash and a minimum customer rating, and returns them with the driver profile', async () => {
    let me = (await call('GET', '/v1/drivers/me', driver)).json();
    expect(me.accept_cash).toBe(true);
    expect(me.min_rider_rating).toBeNull();
    const r = await call('PUT', '/v1/drivers/me/preferences', driver, { accept_cash: false, min_rider_rating: 4.5 });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ accept_cash: false, min_rider_rating: 4.5 });
    // Only the fields given change.
    expect((await call('PUT', '/v1/drivers/me/preferences', driver, { accept_cash: true })).json()).toMatchObject({ accept_cash: true, min_rider_rating: 4.5 });
    me = (await call('GET', '/v1/drivers/me', driver)).json();
    expect(me).toMatchObject({ accept_cash: true, min_rider_rating: 4.5 });
    // Only the offered choices.
    expect((await call('PUT', '/v1/drivers/me/preferences', driver, { min_rider_rating: 2 })).statusCode).toBe(400);
    expect((await call('PUT', '/v1/drivers/me/preferences', await signIn(PHONE.rider, 'rider'), { accept_cash: false })).statusCode).toBe(403);
  });

  it('keeps drivers whose minimum is above the customer\'s average away from the offer (new customers go to everyone)', async () => {
    await db.query(`UPDATE drivers SET active_mode = 'both' WHERE id = $1`, [DRIVER]);
    await db.query(`UPDATE drivers SET active_mode = 'parcel', min_rider_rating = NULL WHERE id = $1`, [OTHER]);
    const filtered = (avg: number | null, count: number) =>
      Dispatcher.prototype.ratingFiltered.call({ db } as never, { rider_rating: { average: avg, count } } as never);
    expect([...await filtered(4.2, 2)]).not.toContain(DRIVER); // "new" customer: under 3 ratings
    expect([...await filtered(4.2, 10)]).toContain(DRIVER);
    expect([...await filtered(4.2, 10)]).not.toContain(OTHER);
    expect([...await filtered(4.5, 10)]).not.toContain(DRIVER);
    expect([...await filtered(4.8, 10)]).not.toContain(DRIVER);
    // Offline drivers don't matter.
    await db.query(`UPDATE drivers SET active_mode = 'offline' WHERE id = ANY($1)`, [[DRIVER, OTHER]]);
    expect([...await filtered(3.0, 10)]).not.toContain(DRIVER);
  });

  it('keeps drivers who turned off pets or extra cargo away from those rides only', async () => {
    const r = await call('PUT', '/v1/drivers/me/preferences', driver, { accept_pets: false });
    expect(r.json()).toMatchObject({ accept_pets: false, accept_extra_cargo: true });
    const out = (row: object) => Dispatcher.prototype.optionFiltered.call({ db } as never, row as never);
    expect((await out({ service_type: 'taxi', has_pet: true, extra_cargo: true })).get(DRIVER)).toBe('no_pets');
    expect((await out({ service_type: 'taxi', has_pet: true })).has(OTHER)).toBe(false);
    expect((await out({ service_type: 'taxi', extra_cargo: true })).has(DRIVER)).toBe(false);
    expect((await out({ service_type: 'taxi' })).size).toBe(0);
    expect((await out({ service_type: 'parcel', has_pet: true })).size).toBe(0);
    await call('PUT', '/v1/drivers/me/preferences', driver, { accept_pets: true, accept_extra_cargo: false });
    expect((await call('GET', '/v1/drivers/me', driver)).json()).toMatchObject({ accept_pets: true, accept_extra_cargo: false });
    expect((await out({ service_type: 'taxi', has_pet: true, extra_cargo: true })).get(DRIVER)).toBe('no_extra_cargo');
  });

  it('keeps pets larger than the driver takes away from them, and offers a pet of unknown size', async () => {
    const out = (row: object) => Dispatcher.prototype.optionFiltered.call({ db } as never, { service_type: 'taxi', has_pet: true, ...row } as never);
    expect((await call('GET', '/v1/drivers/me', driver)).json().max_pet_size).toBe('large');
    const r = await call('PUT', '/v1/drivers/me/preferences', driver, { accept_pets: true, accept_extra_cargo: true, max_pet_size: 'medium' });
    expect(r.json()).toMatchObject({ accept_pets: true, max_pet_size: 'medium' });
    expect((await out({ pet_size: 'large' })).get(DRIVER)).toBe('pet_too_large');
    expect((await out({ pet_size: 'medium' })).has(DRIVER)).toBe(false);
    expect((await out({ pet_size: 'small' })).has(DRIVER)).toBe(false);
    expect((await out({ pet_size: null })).has(DRIVER)).toBe(false); // older rider app
    expect((await out({ pet_size: 'large' })).has(OTHER)).toBe(false);
    expect((await call('PUT', '/v1/drivers/me/preferences', driver, { max_pet_size: 'huge' })).statusCode).toBe(400);
    // Turning pets off wins, and keeps the size for later.
    expect((await call('PUT', '/v1/drivers/me/preferences', driver, { accept_pets: false })).json()).toMatchObject({ max_pet_size: 'medium' });
    expect((await out({ pet_size: 'small' })).get(DRIVER)).toBe('no_pets');
  });

  it('counts time online through every change of mode', async () => {
    await db.query(`DELETE FROM driver_online_sessions WHERE driver_id = $1`, [DRIVER]);
    await db.query(`UPDATE drivers SET active_mode = 'taxi' WHERE id = $1`, [DRIVER]);
    await db.query(`UPDATE drivers SET active_mode = 'both' WHERE id = $1`, [DRIVER]); // still the same session
    let s = (await db.query(`SELECT * FROM driver_online_sessions WHERE driver_id = $1`, [DRIVER])).rows;
    expect(s).toHaveLength(1);
    expect(s[0].ended_at).toBeNull();
    await db.query(`UPDATE drivers SET active_mode = 'offline' WHERE id = $1`, [DRIVER]);
    s = (await db.query(`SELECT * FROM driver_online_sessions WHERE driver_id = $1`, [DRIVER])).rows;
    expect(s[0].ended_at).not.toBeNull();
    // A two-hour session earlier today.
    await db.query(`UPDATE driver_online_sessions SET started_at = now() - interval '2 hours 1 minute', ended_at = now() - interval '1 minute' WHERE driver_id = $1`, [DRIVER]);
  });

  it('reports hours online and how customers\' payments were split on the Earnings tab', async () => {
    const quote = { total_cents: 2300, tax_total_cents: 300, driver_payout: { net_to_driver_cents: 1500, platform_fee_cents: 500 } };
    await trip(TRIP, 'completed', quote, 500);
    const e = (await call('GET', '/v1/drivers/me/earnings', driver)).json();
    const today = e.totals.today;
    // Today may have started less than 2 hours ago (just after midnight): at most 2 h, more than 0.
    expect(today.online_seconds).toBeGreaterThan(0);
    expect(today.online_seconds).toBeLessThanOrEqual(2 * 3600 + 5);
    expect(e.totals.month.online_seconds).toBeGreaterThanOrEqual(today.online_seconds);
    expect(today.fare_breakdown).toEqual({ customer_cents: 2300, driver_cents: 1500, fee_cents: 500, tax_cents: 300, other_cents: 0 });
  });
});
