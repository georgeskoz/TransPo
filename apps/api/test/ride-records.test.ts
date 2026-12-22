// Ride history, missed rides, reports, the driver's locked name and photo.
// Needs DATABASE_URL (migrated + seeded). Ids end in 9eX, phones +1819555096x.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, createPool, type RouteProvider } from '../src/app';
import { staffMay } from '../src/staff-access';
import { LocalObjectStore } from '../src/storage';
import { staffLogin } from './staff-login';

const url = process.env.DATABASE_URL;
const fixedRoute: RouteProvider = { async route() { return { distance_m: 5_000, duration_s: 600 }; } };
const U = { rider: '10000000-0000-0000-0000-0000000009e1', driver: '10000000-0000-0000-0000-0000000009e2', admin: '10000000-0000-0000-0000-0000000009e3', rider2: '10000000-0000-0000-0000-0000000009e4', reviewer: '10000000-0000-0000-0000-0000000009e5' };
const DRIVER = '20000000-0000-0000-0000-0000000009e2';
const id = (n: number) => `30000000-0000-4000-8000-0000000009e${n}`;
const DONE = id(1), CANCELLED = id(2), OLD = id(3), MISSED = id(4), DECLINED = id(5), RETAKEN = id(6), LIVE = id(7);
const PHONE = { rider: '+18195550961', driver: '+18195550962', rider2: '+18195550964' };
const EMAIL = 'records-admin@transpo.test', REVIEWER = 'records-reviewer@transpo.test';
/** Smallest thing that starts like a JPEG and is long enough. */
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 1)]).toString('base64');

it('accounting and dispatch staff may follow up reports, never change a photo', () => {
  for (const role of ['finance', 'dispatcher'] as const) {
    expect(staffMay(role, 'GET', '/v1/admin/trip-reports')).toBe(true);
    expect(staffMay(role, 'PATCH', `/v1/admin/trip-reports/${DONE}`)).toBe(true);
    expect(staffMay(role, 'PUT', `/v1/admin/drivers/${DRIVER}/photo`)).toBe(false);
  }
});

describe.skipIf(!url)('ride records and reports (PostGIS)', () => {
  const db = createPool(url);
  const store = new LocalObjectStore(mkdtempSync(join(tmpdir(), 'transpo-photos-')), 'test-secret');
  const app = buildApp({ db, routes: fixedRoute, store, push: null, auth: { secret: 'test-secret-test-secret-test-secret-1234', sender: { async send() {} }, exposeCodes: true } });
  const h: Record<'admin' | 'reviewer' | 'rider' | 'driver' | 'rider2', string> = { admin: '', reviewer: '', rider: '', driver: '', rider2: '' };

  async function signIn(phone: string, role: 'rider' | 'driver') {
    const { challenge_id, dev_code } = (await app.inject({ method: 'POST', url: '/v1/auth/otp/start', payload: { phone, role } })).json();
    const res = await app.inject({ method: 'POST', url: '/v1/auth/otp/verify', payload: { challenge_id, code: dev_code } });
    return `Bearer ${res.json().access_token}`;
  }
  const call = (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, auth: string, payload?: object) => app.inject({ method, url: path, headers: { authorization: auth }, payload });

  async function cleanup() {
    await db.query(`DELETE FROM trips WHERE id = ANY($1)`, [[1, 2, 3, 4, 5, 6, 7].map(id)]);
    await db.query(`DELETE FROM drivers WHERE id = $1`, [DRIVER]);
    const ids = Object.values(U);
    await db.query(`DELETE FROM staff_members WHERE user_id = ANY($1)`, [ids]);
    await db.query(`DELETE FROM auth_sessions WHERE user_id = ANY($1)`, [ids]);
    await db.query(`DELETE FROM users WHERE id = ANY($1)`, [ids]);
    await db.query(`DELETE FROM otp_challenges WHERE destination = ANY($1)`, [[...Object.values(PHONE), EMAIL, REVIEWER]]);
  }
  async function trip(tripId: string, p: { status: string; driver?: string | null; days?: number; charged?: number | null; method?: string | null; by?: string }) {
    const j = (await db.query(`SELECT id FROM jurisdictions WHERE code = 'CA-QC'`)).rows[0].id;
    const tariff = (await db.query(`SELECT id FROM tariff_profiles LIMIT 1`)).rows[0].id;
    const tax = (await db.query(`SELECT id FROM tax_profiles LIMIT 1`)).rows[0].id;
    await db.query(
      `INSERT INTO trips (id, service_type, customer_id, driver_id, jurisdiction_id, tariff_id, tax_profile_id, pickup_point, dropoff_point, pickup_address, dropoff_address,
                          status, total_cents, charged_cents, payment_method, cancelled_by, quote, requested_at, completed_at, cancelled_at)
       VALUES ($1, 'taxi', $2, $3, $4, $5, $6, 'SRID=4326;POINT(-75.72 45.43)', 'SRID=4326;POINT(-75.70 45.44)', '1 rue A', '2 rue B', $7, 2000, $8, $9, $10, '{"fees":[]}',
               now() - make_interval(days => $11::int, mins => 30),
               CASE WHEN $7 = 'completed' THEN now() - make_interval(days => $11::int) END, CASE WHEN $7 = 'cancelled' THEN now() - make_interval(days => $11::int) END)`,
      [tripId, U.rider, p.driver === undefined ? DRIVER : p.driver, j, tariff, tax, p.status, p.charged ?? null, p.method ?? null, p.by ?? null, p.days ?? 0]);
  }

  beforeAll(async () => {
    await cleanup();
    await db.query(
      `INSERT INTO users (id, phone_e164, email, full_name) VALUES ($1, $6, NULL, 'Rita Records'), ($2, $7, NULL, 'Marc Antoine Tremblay'), ($3, NULL, $9, 'Ada Admin'),
              ($4, $8, NULL, 'Other Rider'), ($5, NULL, $10, 'Rob Reviewer')`,
      [U.rider, U.driver, U.admin, U.rider2, U.reviewer, PHONE.rider, PHONE.driver, PHONE.rider2, EMAIL, REVIEWER]);
    await db.query(`INSERT INTO staff_members (user_id, staff_role) VALUES ($1, 'admin'), ($2, 'reviewer')`, [U.admin, U.reviewer]);
    await db.query(`INSERT INTO drivers (id, user_id, driver_class, status, active_mode) VALUES ($1, $2, 'taxi_and_delivery', 'approved', 'offline')`, [DRIVER, U.driver]);
    await trip(DONE, { status: 'completed', days: 1, charged: 2350, method: 'cash' });
    await trip(CANCELLED, { status: 'cancelled', days: 2, by: 'rider' });
    await trip(OLD, { status: 'completed', days: 90, charged: 1000, method: 'card' });
    await trip(MISSED, { status: 'unfulfilled', driver: null });
    await trip(DECLINED, { status: 'cancelled', driver: null, days: 3 });
    await trip(RETAKEN, { status: 'completed', days: 4 });
    await db.query(
      `INSERT INTO driver_offers (trip_id, driver_id, result, offered_at) VALUES ($1, $4, 'declined', now() - interval '2 minutes'), ($1, $4, 'timeout', now() - interval '1 minute'),
              ($2, $4, 'declined', now() - interval '3 days'), ($3, $4, 'timeout', now() - interval '4 days'), ($3, $4, 'accepted', now() - interval '4 days' + interval '1 minute')`,
      [MISSED, DECLINED, RETAKEN, DRIVER]);
    h.admin = `Bearer ${(await staffLogin(app, db, EMAIL)).json().access_token}`;
    h.reviewer = `Bearer ${(await staffLogin(app, db, REVIEWER)).json().access_token}`;
    h.rider = await signIn(PHONE.rider, 'rider');
    h.rider2 = await signIn(PHONE.rider2, 'rider');
    h.driver = await signIn(PHONE.driver, 'driver');
  });
  afterAll(async () => { await cleanup(); await app.close(); await db.end(); });

  it('shows riders their past rides with the driver, fare and payment', async () => {
    const r = (await call('GET', '/v1/me/trips', h.rider)).json().trips;
    expect(r.map((t: any) => t.id)).toEqual([MISSED, DONE, CANCELLED, DECLINED, RETAKEN, OLD]);
    expect(r[1]).toMatchObject({ status: 'completed', fare_cents: 2350, payment_method: 'cash', pickup_address: '1 rue A', driver: { name: 'Marc T.' }, report: null });
    expect(typeof r[1].driver.number).toBe('number');
    expect(r[0]).toMatchObject({ status: 'unfulfilled', driver: null, fare_cents: null });
    const older = (await call('GET', `/v1/me/trips?limit=2&before=${encodeURIComponent(r[1].ended_at)}`, h.rider)).json().trips;
    expect(older.map((t: any) => t.id)).toEqual([CANCELLED, DECLINED]);
    expect((await call('GET', '/v1/me/trips', h.rider2)).json().trips).toEqual([]);
    expect((await call('GET', '/v1/me/trips', h.driver)).statusCode).toBe(403);
  });

  it('gives drivers the details of their rides: rider first name only, fare, who cancelled', async () => {
    const r = (await call('GET', '/v1/drivers/me/trips', h.driver)).json().trips;
    expect(r.find((t: any) => t.id === DONE)).toMatchObject({ rider_first_name: 'Rita', fare_cents: 2350, street_hail: false, report: null });
    expect(r.find((t: any) => t.id === CANCELLED)).toMatchObject({ cancelled_by: 'rider', fare_cents: null });
    expect(JSON.stringify(r)).not.toContain('Records');
  });

  it('lists the rides a driver let go, once each, for the driver and for staff', async () => {
    const r = (await call('GET', '/v1/drivers/me/missed-offers', h.driver)).json();
    expect(r.days).toBe(30);
    expect(r.offers.map((o: any) => [o.trip_id, o.result])).toEqual([[MISSED, 'timeout'], [DECLINED, 'declined']]);
    expect(r.offers[0]).toMatchObject({ pickup_address: '1 rue A', estimate_cents: 2000, service_type: 'taxi' });
    const staff = (await call('GET', `/v1/admin/drivers/${DRIVER}`, h.admin)).json();
    expect(staff.offers.recent_missed.map((o: any) => o.trip_id)).toEqual([MISSED, DECLINED]);
  });

  it('takes reports from both sides of a ride and only from them', async () => {
    expect((await call('POST', `/v1/trips/${DONE}/report`, h.rider2, { category: 'behaviour' })).statusCode).toBe(404);
    expect((await call('POST', `/v1/trips/${DONE}/report`, h.rider, { category: 'damage' })).json().error).toBe('invalid_report');
    expect((await call('POST', `/v1/trips/${DONE}/report`, h.rider, { category: 'other', message: '  ' })).json().error).toBe('report_message_required');
    expect((await call('POST', `/v1/trips/${MISSED}/report`, h.rider, { category: 'safety' })).json().error).toBe('report_no_driver');
    expect((await call('POST', `/v1/trips/${OLD}/report`, h.rider, { category: 'safety' })).json().error).toBe('report_too_late');
    const mine = await call('POST', `/v1/trips/${DONE}/report`, h.rider, { category: 'behaviour', message: 'On the phone' });
    expect(mine.statusCode).toBe(201);
    expect((await call('POST', `/v1/trips/${CANCELLED}/report`, h.driver, { category: 'safety' })).statusCode).toBe(201);
    // Each sees their own, never the other's.
    expect((await call('GET', '/v1/me/trips', h.rider)).json().trips.find((t: any) => t.id === DONE).report).toMatchObject({ category: 'behaviour', status: 'open' });
    const driverSide = (await call('GET', '/v1/drivers/me/trips', h.driver)).json().trips;
    expect(driverSide.find((t: any) => t.id === DONE).report).toBeNull();
    expect(driverSide.find((t: any) => t.id === CANCELLED).report).toMatchObject({ category: 'safety' });
    for (let i = 0; i < 4; i++) await call('POST', `/v1/trips/${DONE}/report`, h.rider, { category: 'fare' });
    expect((await call('POST', `/v1/trips/${DONE}/report`, h.rider, { category: 'fare' })).json().error).toBe('report_limit');
  });

  it('lets staff follow up and close reports', async () => {
    expect((await call('GET', '/v1/admin/trip-reports', h.rider)).statusCode).toBe(403);
    const all = (await call('GET', '/v1/admin/trip-reports', h.admin)).json();
    const ours = all.reports.filter((r: any) => r.driver_id === DRIVER);
    expect(ours).toHaveLength(6);
    expect(ours[0]).toMatchObject({ category: 'safety', reported_by: 'driver' }); // safety first
    const b = ours.find((r: any) => r.category === 'behaviour');
    expect(b).toMatchObject({ message: 'On the phone', driver_name: 'Marc Antoine Tremblay', rider_name: 'Rita Records', driver_phone: PHONE.driver });
    const done = await call('PATCH', `/v1/admin/trip-reports/${b.id}`, h.admin, { status: 'resolved', note: 'Called the driver' });
    expect(done.json()).toMatchObject({ status: 'resolved', staff_note: 'Called the driver' });
    const after = (await call('GET', '/v1/admin/trip-reports?status=resolved', h.admin)).json().reports.find((r: any) => r.id === b.id);
    expect(after.handled_by_name).toBe('Ada Admin');
    expect((await call('PATCH', `/v1/admin/trip-reports/${DONE}`, h.admin, { status: 'open' })).json().error).toBe('report_not_found');
  });

  it('locks a driver\'s name in both apps; staff can still change it', async () => {
    const refused = await call('PATCH', '/v1/me', h.driver, { full_name: 'Someone Else' });
    expect(refused.statusCode).toBe(403);
    expect(refused.json().error).toBe('name_locked');
    const same = await call('PATCH', '/v1/me', h.driver, { full_name: 'Marc Antoine Tremblay', locale: 'en-CA' });
    expect(same.json().user).toMatchObject({ name_locked: true, locale: 'en-CA' });
    const asRider = await signIn(PHONE.driver, 'rider');
    expect((await call('PATCH', '/v1/me', asRider, { full_name: 'Someone Else' })).json().error).toBe('name_locked');
    expect((await call('PATCH', '/v1/me', h.rider, { full_name: 'Rita Renamed' })).json().user).toMatchObject({ full_name: 'Rita Renamed', name_locked: false });
    expect((await call('PATCH', `/v1/admin/drivers/${DRIVER}/profile`, h.admin, { full_name: 'Marc Tremblay' })).json().changed).toEqual(['full_name']);
  });

  it('shows the rider the photo an admin set, and nobody else can set it', async () => {
    const path = `/v1/admin/drivers/${DRIVER}/photo`;
    expect((await call('PUT', path, h.driver, { image: JPEG })).statusCode).toBe(403);
    expect((await call('PUT', path, h.reviewer, { image: JPEG })).json().error).toBe('admin_only');
    expect((await call('PUT', path, h.admin, { image: Buffer.alloc(300, 7).toString('base64') })).json().error).toBe('invalid_photo');
    const set = await call('PUT', path, h.admin, { image: JPEG });
    expect(set.statusCode).toBe(200);
    const shown = await app.inject({ method: 'GET', url: set.json().photo_url });
    expect(shown.headers['content-type']).toBe('image/jpeg');
    expect((await call('GET', '/v1/drivers/me', h.driver)).json().photo_url).toBe(set.json().photo_url);

    await trip(LIVE, { status: 'matched' });
    const live = (await call('GET', `/v1/trips/${LIVE}`, h.rider)).json();
    expect(live.driver).toMatchObject({ first_name: 'Marc', name: 'Marc T.', photo_url: set.json().photo_url });

    const before = (await db.query(`SELECT photo_storage_key AS k FROM drivers WHERE id = $1`, [DRIVER])).rows[0].k;
    expect((await call('DELETE', path, h.admin)).json()).toEqual({ photo_url: null });
    expect(await store.head(before)).toBeNull();
    const audit = (await call('GET', `/v1/admin/drivers/${DRIVER}`, h.admin)).json().audit.filter((e: any) => e.detail.changes?.photo);
    expect(audit).toHaveLength(2);
  });
});
