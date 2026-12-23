// Ratings both ways: the driver rates the customer, averages shown to each side, the low-rating flag for staff.
// Needs DATABASE_URL (migrated + seeded). Ids end in 8eX, phones +1819555086x.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, createPool, type RouteProvider } from '../src/app';
import { toLiveTrip } from '../src/live/dispatcher';
import { publicRating, summary } from '../src/ratings';
import { staffLogin } from './staff-login';

const url = process.env.DATABASE_URL;
const fixedRoute: RouteProvider = { async route() { return { distance_m: 5_000, duration_s: 600 }; } };

const U = { rider: '10000000-0000-0000-0000-0000000008e1', driver: '10000000-0000-0000-0000-0000000008e2', admin: '10000000-0000-0000-0000-0000000008e3', rider2: '10000000-0000-0000-0000-0000000008e4' };
const DRIVER = '20000000-0000-0000-0000-0000000008e2';
const TRIP = '30000000-0000-4000-8000-0000000008e1';
const OPEN_TRIP = '30000000-0000-4000-8000-0000000008e2';
const OTHER_TRIP = '30000000-0000-4000-8000-0000000008e3';
const PAST = (n: number) => `30000000-0000-4000-8000-0000000008${(0xf0 + n).toString(16)}`; // 8f0..8f5
const PHONE = { rider: '+18195550861', driver: '+18195550862', rider2: '+18195550864' };
const EMAIL = 'ratings-admin@transpo.test';

describe('rating rules (no database)', () => {
  it('shows an average to others only from 3 ratings, with one decimal', () => {
    expect(publicRating({ average: '4.67', count: 2 })).toEqual({ average: null, count: 2 });
    expect(publicRating({ average: '4.67', count: '3' })).toEqual({ average: 4.7, count: 3 });
    expect(publicRating(null)).toEqual({ average: null, count: 0 });
  });
  it('flags under 4.0 from 5 ratings, for staff only', () => {
    expect(summary({ average: 3.5, count: 4 }).low).toBe(false);
    expect(summary({ average: 3.99, count: 5 }).low).toBe(true);
    expect(summary({ average: 4, count: 50 }).low).toBe(false);
    expect(summary({ average: null, count: 0 })).toEqual({ average: null, count: 0, low: false });
  });
});

describe.skipIf(!url)('ratings both ways (PostGIS)', () => {
  const db = createPool(url);
  const app = buildApp({ db, routes: fixedRoute, push: null, auth: { secret: 'test-secret-test-secret-test-secret-1234', sender: { async send() {} }, exposeCodes: true } });
  const h: Record<'admin' | 'rider' | 'driver' | 'rider2', string> = { admin: '', rider: '', driver: '', rider2: '' };

  async function signIn(phone: string, role: 'rider' | 'driver') {
    const { challenge_id, dev_code } = (await app.inject({ method: 'POST', url: '/v1/auth/otp/start', payload: { phone, role } })).json();
    const res = await app.inject({ method: 'POST', url: '/v1/auth/otp/verify', payload: { challenge_id, code: dev_code } });
    return `Bearer ${res.json().access_token}`;
  }
  const call = (method: 'GET' | 'POST' | 'PUT', path: string, auth: string, payload?: object) => app.inject({ method, url: path, headers: { authorization: auth }, payload });

  async function cleanup() {
    const trips = [TRIP, OPEN_TRIP, OTHER_TRIP, ...[0, 1, 2, 3, 4, 5].map(PAST)];
    await db.query(`DELETE FROM trips WHERE id = ANY($1)`, [trips]);
    await db.query(`DELETE FROM drivers WHERE id = $1`, [DRIVER]);
    const ids = Object.values(U);
    await db.query(`DELETE FROM staff_members WHERE user_id = ANY($1)`, [ids]);
    await db.query(`DELETE FROM auth_sessions WHERE user_id = ANY($1)`, [ids]);
    await db.query(`DELETE FROM users WHERE id = ANY($1)`, [ids]);
    await db.query(`DELETE FROM otp_challenges WHERE destination = ANY($1)`, [[...Object.values(PHONE), EMAIL]]);
  }

  async function trip(id: string, customer: string, status: string, completedDaysAgo: number | null) {
    const j = (await db.query(`SELECT id FROM jurisdictions WHERE code = 'CA-QC'`)).rows[0].id;
    const tariff = (await db.query(`SELECT id FROM tariff_profiles LIMIT 1`)).rows[0].id;
    const tax = (await db.query(`SELECT id FROM tax_profiles LIMIT 1`)).rows[0].id;
    await db.query(
      `INSERT INTO trips (id, service_type, customer_id, driver_id, jurisdiction_id, tariff_id, tax_profile_id, pickup_point, dropoff_point,
                          status, total_cents, requested_at, completed_at)
       VALUES ($1, 'taxi', $2, $3, $4, $5, $6, 'SRID=4326;POINT(-75.72 45.43)', 'SRID=4326;POINT(-75.70 45.44)', $7, 2000,
               now() - interval '20 days', CASE WHEN $8::int IS NULL THEN NULL ELSE now() - make_interval(days => $8::int) END)`,
      [id, customer, DRIVER, j, tariff, tax, status, completedDaysAgo]);
  }

  beforeAll(async () => {
    await cleanup();
    await db.query(
      `INSERT INTO users (id, phone_e164, email, full_name) VALUES ($1, $4, NULL, 'Rita Rated'), ($2, $5, NULL, 'Dan Rater'), ($3, NULL, $7, 'Ada Admin'), ($6, $8, NULL, 'Other Rider')`,
      [U.rider, U.driver, U.admin, PHONE.rider, PHONE.driver, U.rider2, EMAIL, PHONE.rider2]);
    await db.query(`INSERT INTO staff_members (user_id, staff_role) VALUES ($1, 'super_admin')`, [U.admin]);
    await db.query(`INSERT INTO drivers (id, user_id, driver_class, status, active_mode) VALUES ($1, $2, 'taxi_and_delivery', 'approved', 'offline')`, [DRIVER, U.driver]);
    await trip(TRIP, U.rider, 'completed', 1);
    await trip(OPEN_TRIP, U.rider, 'in_progress', null);
    await trip(OTHER_TRIP, U.rider2, 'completed', 20);
    h.admin = `Bearer ${(await staffLogin(app, db, EMAIL)).json().access_token}`;
    h.rider = await signIn(PHONE.rider, 'rider');
    h.driver = await signIn(PHONE.driver, 'driver');
    h.rider2 = await signIn(PHONE.rider2, 'rider');
  });

  afterAll(async () => { await cleanup(); await app.close(); await db.end(); });

  it('lets the driver rate the customer of their finished trip, once', async () => {
    const rate = (id: string, payload: object, who = h.driver) => call('POST', `/v1/trips/${id}/rating`, who, payload);
    expect((await rate(TRIP, { stars: 0 })).json().error).toBe('invalid_rating');
    expect((await rate(OPEN_TRIP, { stars: 4 })).json().error).toBe('trip_not_completed');
    expect((await rate(OTHER_TRIP, { stars: 4 })).json().error).toBe('rating_too_late');
    expect((await rate(TRIP, { stars: 2 }, h.rider2)).statusCode).toBe(404); // not their trip
    expect((await rate(TRIP, { stars: 2 }, h.admin)).statusCode).toBe(403);
    const r = await rate(TRIP, { stars: 2, comment: 'A claqué la porte' });
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({ trip_id: TRIP, stars: 2, comment: 'A claqué la porte' });
    expect((await rate(TRIP, { stars: 5 })).json().error).toBe('already_rated');
    const row = (await db.query(`SELECT rider_id, driver_id FROM rider_ratings WHERE trip_id = $1`, [TRIP])).rows[0];
    expect(row).toEqual({ rider_id: U.rider, driver_id: DRIVER });
    // The rider's own rating of the same trip is separate.
    expect((await rate(TRIP, { stars: 5 }, h.rider)).statusCode).toBe(201);
  });

  it('shows each person their own average only from 3 ratings', async () => {
    expect((await call('GET', '/v1/me/rating', h.rider)).json()).toEqual({ average: null, count: 1 });
    expect((await call('GET', '/v1/me/rating', h.driver)).json()).toEqual({ average: null, count: 1 });
    expect((await call('GET', '/v1/me/rating', h.admin)).statusCode).toBe(403);
  });

  it('puts the other side’s average on live trips, never the comments', async () => {
    const row = (await app.live.dispatcher.trip(TRIP))!;
    const forDriver = toLiveTrip(row, 'driver');
    const forRider = toLiveTrip(row, 'rider');
    expect(forDriver.rider_rating).toEqual({ average: null, count: 1 });
    expect(forDriver.driver_rating).toBeUndefined();
    expect(forRider.driver_rating).toEqual({ average: null, count: 1 });
    expect(forRider.rider_rating).toBeUndefined();
    expect(JSON.stringify(forDriver)).not.toContain('claqué');
  });

  it('flags a low average for staff, without blocking anyone', async () => {
    // Five more 1-3 star ratings for the rider: average (2+3+2+1+3+2)/6 = 2.17 over 6 ratings.
    const stars = [3, 2, 1, 3, 2];
    for (let i = 0; i < stars.length; i++) {
      await trip(PAST(i), U.rider, 'completed', 2 + i);
      await db.query(`INSERT INTO rider_ratings (trip_id, driver_id, rider_id, stars) VALUES ($1, $2, $3, $4)`, [PAST(i), DRIVER, U.rider, stars[i]]);
    }
    const list = (await call('GET', '/v1/admin/ratings', h.admin)).json();
    const flagged = list.riders.find((r: any) => r.id === U.rider);
    expect(flagged).toMatchObject({ full_name: 'Rita Rated', count: 6, low_count: 4 });
    expect(flagged.average).toBeCloseTo(2.17, 2);
    expect(list.drivers.find((d: any) => d.id === DRIVER)).toBeUndefined(); // one 5-star rating
    expect(list.recent.find((r: any) => r.trip_id === TRIP && r.rated === 'rider')).toMatchObject({ stars: 2, comment: 'A claqué la porte', driver_name: 'Dan Rater' });

    const people = (await call('GET', `/v1/admin/riders?q=${encodeURIComponent('Rita Rated')}`, h.admin)).json();
    expect(people[0].rating).toEqual({ average: 2.17, count: 6, low: true });
    expect((await call('GET', '/v1/me/rating', h.rider)).json()).toEqual({ average: 2.2, count: 6 });
    // Still able to use the app: nothing is blocked automatically.
    expect((await db.query(`SELECT disabled_at FROM users WHERE id = $1`, [U.rider])).rows[0].disabled_at).toBeNull();

    const trip_ = (await call('GET', `/v1/admin/trips/${TRIP}`, h.admin)).json();
    expect(trip_.ratings).toMatchObject({ of_driver: { stars: 5 }, of_rider: { stars: 2, comment: 'A claqué la porte' } });
    const drivers = (await call('GET', '/v1/admin/drivers', h.admin)).json();
    expect(drivers.find((d: any) => d.id === DRIVER).rating).toEqual({ average: 5, count: 1, low: false });
    const profile = (await call('GET', `/v1/admin/drivers/${DRIVER}`, h.admin)).json();
    expect(profile.rating).toMatchObject({ average: 5, count: 1, average_recent: 5, low: false });
    expect(profile.rating.recent).toBeUndefined();
  });

  it('offers each side its own reasons, copies the wording, and ignores them at 5 stars', async () => {
    const forRider = (await call('GET', '/v1/rating-reasons', h.rider)).json().reasons;
    const forDriver = (await call('GET', '/v1/rating-reasons', h.driver)).json().reasons;
    expect(forRider.map((r: any) => r.en)).toEqual(['Late', 'Driving', 'Car not clean', 'Behaviour', 'Route', 'Other']);
    expect(forDriver.map((r: any) => r.en)).toEqual(['Made me wait', 'Behaviour', 'Left a mess', 'Wrong address', 'Payment problem', 'Other']);
    expect((await call('GET', '/v1/rating-reasons', h.admin)).statusCode).toBe(403);

    // The ride history offers the rating for 14 days, then shows the stars given.
    const mine = async (id: string) => (await call('GET', '/v1/me/trips?limit=100', h.rider)).json().trips.find((t: any) => t.id === id);
    expect(await mine(PAST(0))).toMatchObject({ my_stars: null, can_rate: true });
    // A driver's reason sent by a rider is dropped; the rating still counts.
    const r = await call('POST', `/v1/trips/${PAST(0)}/rating`, h.rider, { stars: 3, reasons: [forRider[2].id, forRider[0].id, forDriver[0].id] });
    expect(r.statusCode).toBe(201);
    expect(r.json().reasons).toEqual([{ fr: 'En retard', en: 'Late' }, { fr: 'Véhicule pas propre', en: 'Car not clean' }]);
    expect(await mine(PAST(0))).toMatchObject({ my_stars: 3, can_rate: false });
    expect((await call('POST', `/v1/trips/${PAST(1)}/rating`, h.rider, { stars: 5, reasons: [forRider[0].id] })).json().reasons).toEqual([]);

    const recent = async (stars: string) => (await call('GET', `/v1/admin/ratings?stars=${stars}`, h.admin)).json().recent.filter((x: any) => x.driver_id === DRIVER && x.rated === 'driver');
    expect(await recent('all')).toMatchObject([{ trip_id: PAST(0), stars: 3, reasons: [{ en: 'Late' }, { en: 'Car not clean' }] }]);
    expect(await recent('mid')).toHaveLength(1);
    expect(await recent('low')).toHaveLength(0);
    expect((await call('GET', `/v1/admin/drivers/${DRIVER}`, h.admin)).json().rating.comments).toMatchObject([{ trip_id: PAST(0), comment: null, reasons: [{ en: 'Late' }, { en: 'Car not clean' }] }]);
  });

  it('lets admins edit the lists: rename, reorder, add, remove', async () => {
    const list = async () => (await call('GET', '/v1/admin/rating-reasons', h.admin)).json().driver as { id: string; fr: string; en: string }[];
    const put = (reasons: object[], who = h.admin, side = 'driver') => call('PUT', `/v1/admin/rating-reasons/${side}`, who, { reasons });
    const start = await list();
    try {
      const next = [{ ...start[1]!, en: 'Unsafe driving' }, start[0]!, { fr: 'Musique trop forte', en: 'Music too loud' }];
      const r = await put(next);
      expect(r.statusCode).toBe(200);
      expect((await call('GET', '/v1/rating-reasons', h.rider)).json().reasons.map((x: any) => x.en)).toEqual(['Unsafe driving', 'Late', 'Music too loud']);
      const log = (await call('GET', '/v1/admin/settings/changes?area=rating_reasons&limit=1', h.admin)).json().changes[0];
      expect(log).toMatchObject({ target: 'driver', after: [{ en: 'Unsafe driving' }, { en: 'Late' }, { en: 'Music too loud' }] });
      // A phone that still shows a removed reason can send it; past ratings keep their wording.
      const late = await call('POST', `/v1/trips/${PAST(2)}/rating`, h.rider, { stars: 4, reasons: [start[2]!.id] });
      expect(late.json().reasons).toEqual([{ fr: 'Véhicule pas propre', en: 'Car not clean' }]);

      expect((await put([{ fr: 'Sans anglais', en: ' ' }])).json().error).toBe('invalid_rating_reasons');
      expect((await put([start[0]!, start[0]!])).json().error).toBe('invalid_rating_reasons');
      expect((await put([start[0]!], h.admin, 'customer')).json().error).toBe('invalid_rating_reasons'); // other list's reason
      expect((await put(Array.from({ length: 13 }, () => ({ fr: 'x', en: 'x' })))).statusCode).toBe(400);
      expect((await put([], h.rider)).statusCode).toBe(403);
      await db.query(`UPDATE staff_members SET staff_role = 'reviewer' WHERE user_id = $1`, [U.admin]);
      const reviewer = `Bearer ${(await staffLogin(app, db, EMAIL)).json().access_token}`;
      expect((await put([], reviewer)).json().error).toBe('settings_admin_only');
      expect((await call('GET', '/v1/admin/rating-reasons', reviewer)).statusCode).toBe(200);
    } finally {
      await db.query(`UPDATE staff_members SET staff_role = 'super_admin' WHERE user_id = $1`, [U.admin]);
      await put(start);
      await db.query(`DELETE FROM rating_reasons WHERE rated = 'driver' AND NOT active`);
      await db.query(`DELETE FROM settings_changes WHERE area = 'rating_reasons'`);
    }
    expect(await list()).toEqual(start);
  });

  it('is for staff only', async () => {
    expect((await call('GET', '/v1/admin/ratings', h.rider)).statusCode).toBe(403);
  });
});
