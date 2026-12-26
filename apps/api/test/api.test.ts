// Integration tests against a real PostgreSQL + PostGIS database (migrated + seeded).
// Run with DATABASE_URL set; skipped otherwise.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp, createPool, type RouteProvider } from '../src/app';
import { LocalObjectStore } from '../src/storage';
import { staffLogin } from './staff-login';

const url = process.env.DATABASE_URL;
const fixedRoute: RouteProvider = { async route() { return { distance_m: 10_000, duration_s: 900 }; } };

const LAC_LEAMY = { lat: 45.4416, lng: -75.7314 };
const PARLIAMENT = { lat: 45.4236, lng: -75.7009 };
const YOW = { lat: 45.3225, lng: -75.6692 };
const DAY = '2026-12-07T15:00:00Z'; // 10:00 in Gatineau/Ottawa
const NIGHT = '2026-12-08T04:30:00Z'; // 23:30

describe.skipIf(!url)('API (PostGIS)', () => {
  const db = createPool(url);
  const storageDir = mkdtempSync(join(tmpdir(), 'transpo-docs-'));
  const store = new LocalObjectStore(storageDir, 'test-secret');
  const app = buildApp({ db, routes: fixedRoute, store, auth: { secret: 'test-secret-test-secret-test-secret-1234', sender: { async send() {} }, exposeCodes: true } });
  const tok: Record<'rider' | 'courier' | 'taxi' | 'admin', Record<string, string>> = { rider: {}, courier: {}, taxi: {}, admin: {} };
  /** Signs in through the real OTP flow and returns an Authorization header. */
  async function signIn(who: { phone?: string; email?: string }, role: 'rider' | 'driver' | 'admin') {
    if (role === 'admin') {
      const res = await staffLogin(app, db, who.email!);
      return { authorization: `Bearer ${res.json().access_token}` };
    }
    const start = await app.inject({ method: 'POST', url: '/v1/auth/otp/start', payload: { ...who, role } });
    const { challenge_id, dev_code } = start.json();
    const res = await app.inject({ method: 'POST', url: '/v1/auth/otp/verify', payload: { challenge_id, code: dev_code } });
    return { authorization: `Bearer ${res.json().access_token}` };
  }
  const ids = { courier: '20000000-0000-0000-0000-000000000001', taxi: '20000000-0000-0000-0000-000000000002' };

  beforeAll(async () => {
    await db.query(`DELETE FROM otp_challenges WHERE destination IN ('+18195550101', '+16135550102', 'admin@transpo.test')`);
    await db.query(`INSERT INTO users (id, phone_e164, email) VALUES ('10000000-0000-0000-0000-0000000000a1', '+18195550101', NULL),
      ('10000000-0000-0000-0000-0000000000a2', '+16135550102', NULL), ('10000000-0000-0000-0000-0000000000a3', NULL, 'admin@transpo.test')
      ON CONFLICT (id) DO UPDATE SET phone_e164 = EXCLUDED.phone_e164, email = EXCLUDED.email`);
    await db.query(`INSERT INTO staff_members (user_id) VALUES ('10000000-0000-0000-0000-0000000000a3') ON CONFLICT DO NOTHING`);
    await db.query(`DELETE FROM drivers WHERE id = ANY($1)`, [[ids.courier, ids.taxi]]);
    await db.query(`INSERT INTO drivers (id, user_id, driver_class, status) VALUES
      ($1, '10000000-0000-0000-0000-0000000000a1', 'delivery_only', 'approved'),
      ($2, '10000000-0000-0000-0000-0000000000a2', 'taxi_and_delivery', 'approved')`, [ids.courier, ids.taxi]);
    tok.rider = await signIn({ phone: '819-555-0101' }, 'rider');
    tok.courier = await signIn({ phone: '(819) 555-0101' }, 'driver');
    tok.taxi = await signIn({ phone: '+1 613 555 0102' }, 'driver');
    tok.admin = await signIn({ email: 'Admin@TransPo.test' }, 'admin');
  });
  afterAll(async () => {
    await db.query(`DELETE FROM trips WHERE customer_id = '10000000-0000-0000-0000-0000000000a1'`);
    await db.query(`DELETE FROM drivers WHERE id = ANY($1)`, [[ids.courier, ids.taxi]]);
    await app.close();
    await db.end();
    rmSync(storageDir, { recursive: true, force: true });
  });

  const post = (path: string, payload: object, headers: Record<string, string> = {}) =>
    app.inject({ method: 'POST', url: path, payload, headers });

  describe('POST /v1/quotes', () => {
    it('prices a Gatineau pickup with the CTQ tax-included meter, redevance and GST/QST', async () => {
      const res = await post('/v1/quotes', { service_type: 'taxi', operator_type: 'taxi', pickup: LAC_LEAMY, dropoff: YOW, requested_at: DAY, expected_wait_seconds: 240 });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.jurisdiction).toEqual(['CA-QC-GATINEAU', 'CA-QC', 'CA']);
      expect(body.estimate.meter_display_cents).toBe(2768);
      expect(body.estimate.fees.map((f: any) => f.code)).toEqual(['QC_REDEVANCE']);
      expect(body.estimate.total_before_tip_cents).toBe(2872);
    });

    it('uses the night tariff at 23:30 local time', async () => {
      const res = await post('/v1/quotes', { service_type: 'taxi', operator_type: 'taxi', pickup: LAC_LEAMY, dropoff: YOW, requested_at: NIGHT });
      expect(res.json().estimate.meter_display_cents).toBe(470 + 2350);
    });

    it('prices an Ottawa pickup as a metered taxi estimate with HST, even when upfront app pricing is asked for', async () => {
      const res = await post('/v1/quotes', { service_type: 'taxi', operator_type: 'ptc', pickup: PARLIAMENT, dropoff: LAC_LEAMY, requested_at: DAY, expected_wait_seconds: 240 });
      const body = res.json();
      expect(body.jurisdiction[0]).toBe('CA-ON-OTTAWA');
      expect(body.estimate.taxes).toEqual([expect.objectContaining({ code: 'HST', amount_cents: 349 })]);
      expect(body.estimate.fees).toEqual([]); // no PTC accessibility fee: taxis are metered taxis
      expect(body.estimate.total_before_tip_cents).toBe(2686 + 349);
      expect(body.pricing).toEqual({ basis: 'meter', range: { low_cents: 3000, high_cents: 3700 }, hold_cents: 4100 });
    });

    it('prices parcels from the national parcel tariff with local tax and no passenger fees', async () => {
      const res = await post('/v1/quotes', { service_type: 'parcel', pickup: LAC_LEAMY, dropoff: PARLIAMENT, requested_at: DAY });
      const body = res.json();
      expect(body.estimate.fees).toEqual([]);
      expect(body.estimate.taxes.map((t: any) => t.code)).toEqual(['GST', 'QST']);
      expect(body.estimate.fare_cents).toBe(450 + 9 * 100); // $4.50 for the first km, $1 for each of the next 9
      expect(body.pricing).toEqual({ basis: 'upfront', hold_cents: body.estimate.total_cents });
    });

    it('uses the official city limits: Aylmer and Hull are Quebec, ByWard and downtown Ottawa are Ontario', async () => {
      const cases: [{ lat: number; lng: number }, string[], string[]][] = [
        [{ lat: 45.3964, lng: -75.8445 }, ['CA-QC-GATINEAU', 'CA-QC', 'CA'], ['GST', 'QST']], // Aylmer
        [{ lat: 45.4296, lng: -75.7166 }, ['CA-QC-GATINEAU', 'CA-QC', 'CA'], ['GST', 'QST']], // Hull
        [{ lat: 45.4286, lng: -75.6923 }, ['CA-ON-OTTAWA', 'CA-ON', 'CA'], ['HST']], // ByWard Market
        [{ lat: 45.4218, lng: -75.699 }, ['CA-ON-OTTAWA', 'CA-ON', 'CA'], ['HST']], // Bank & Sparks
      ];
      for (const [pickup, chain, taxes] of cases) {
        const res = await post('/v1/quotes', { service_type: 'parcel', pickup, dropoff: YOW, requested_at: DAY });
        expect(res.statusCode, JSON.stringify(pickup)).toBe(200);
        expect(res.json().jurisdiction).toEqual(chain);
        expect(res.json().estimate.taxes.map((t: any) => t.code)).toEqual(taxes);
      }
    });

    it('gives a point in the unclaimed river strip to the nearer city, but not points past the outer edge', async () => {
      const chain = async (lat: number, lng: number) =>
        (await db.query('SELECT code FROM resolve_jurisdiction_chain($1, $2) ORDER BY depth', [lng, lat])).rows.map((r) => r.code);
      expect(await chain(45.4096, -75.7604)).toEqual(['CA-ON-OTTAWA', 'CA-ON', 'CA']); // Champlain Bridge
      expect(await chain(45.5014, -75.5169)).toEqual(['CA-QC-GATINEAU', 'CA-QC', 'CA']); // off Petrie Island
      expect(await chain(45.2008, -76.1997)).toEqual([]); // Almonte, ON
      expect(await chain(43.6532, -79.3832)).toEqual([]); // Toronto
    });

    it('serves taxi pickups in Les Collines-de-l’Outaouais (Wakefield) at the Quebec tariff, under Pro Taxi', async () => {
      const WAKEFIELD = { lat: 45.6405, lng: -75.9287 };
      const res = await post('/v1/quotes', { service_type: 'taxi', pickup: WAKEFIELD, dropoff: LAC_LEAMY, requested_at: DAY });
      expect(res.statusCode).toBe(200);
      const wakefield = res.json(), gatineau = (await post('/v1/quotes', { service_type: 'taxi', pickup: LAC_LEAMY, dropoff: LAC_LEAMY, requested_at: DAY })).json();
      expect(wakefield.jurisdiction).toEqual(['CA-QC-LA-PECHE', 'CA-QC', 'CA']);
      expect(wakefield.estimate.total_cents).toBe(gatineau.estimate.total_cents); // fixed 10 km route: same tariff and taxes
      expect(wakefield.brand).toEqual(gatineau.brand);
    });

    it('serves pickups anywhere in Quebec, and rides to anywhere', async () => {
      const PLACES = { montreal: { lat: 45.5017, lng: -73.5673 }, quebec: { lat: 46.8139, lng: -71.208 }, gaspe: { lat: 48.83, lng: -64.48 }, rouyn: { lat: 48.236, lng: -79.02 }, low: { lat: 45.9, lng: -76.05 } };
      for (const [name, pickup] of Object.entries(PLACES)) {
        const res = await post('/v1/quotes', { service_type: 'taxi', pickup, dropoff: { lat: 43.6532, lng: -79.3832 }, requested_at: DAY }); // to Toronto
        expect(res.statusCode, name).toBe(200);
        expect(res.json().jurisdiction, name).toEqual(['CA-QC', 'CA']);
        expect(res.json().estimate.taxes.map((t: any) => t.code), name).toEqual(['GST', 'QST']);
      }
    });

    it('refuses pickups outside the service area and bad input', async () => {
      expect((await post('/v1/quotes', { service_type: 'taxi', pickup: { lat: 43.65, lng: -79.38 }, dropoff: YOW })).statusCode).toBe(422);
      expect((await post('/v1/quotes', { service_type: 'boat', pickup: YOW, dropoff: YOW })).statusCode).toBe(400);
    });
  });

  describe('POST /v1/drivers/me/mode', () => {
    it('returns 403 when a delivery-only driver asks for taxi or both', async () => {
      for (const mode of ['taxi', 'both']) {
        const res = await post('/v1/drivers/me/mode', { mode }, tok.courier);
        expect(res.statusCode).toBe(403);
        expect(res.json().error).toBe('taxi_not_permitted');
      }
      expect((await post('/v1/drivers/me/mode', { mode: 'parcel' }, tok.courier)).json().active_mode).toBe('parcel');
    });

    it('keeps taxi locked until documents are verified, then allows it', async () => {
      const res = await post('/v1/drivers/me/mode', { mode: 'taxi' }, tok.taxi);
      expect(res.json().error).toBe('taxi_not_approved');
      await db.query('UPDATE drivers SET taxi_approved = true WHERE id = $1', [ids.taxi]);
      expect((await post('/v1/drivers/me/mode', { mode: 'both' }, tok.taxi)).json().active_mode).toBe('both');
    });

    it('database constraints block taxi mode even if the API check is bypassed', async () => {
      await expect(db.query(`UPDATE drivers SET active_mode = 'taxi' WHERE id = $1`, [ids.courier])).rejects.toThrow(/chk_taxi_mode_requires_approval/);
      await expect(db.query(`UPDATE drivers SET taxi_approved = true WHERE id = $1`, [ids.courier])).rejects.toThrow(/chk_taxi_requires_class/);
    });

    it('requires a driver sign-in', async () => {
      expect((await post('/v1/drivers/me/mode', { mode: 'parcel' })).statusCode).toBe(401);
      expect((await post('/v1/drivers/me/mode', { mode: 'parcel' }, tok.rider)).statusCode).toBe(403);
    });
  });

  describe('POST /v1/trips', () => {
    it('requires a signed-in rider', async () => {
      expect((await post('/v1/trips', { service_type: 'taxi', pickup: PARLIAMENT, dropoff: YOW })).statusCode).toBe(401);
      expect((await post('/v1/trips', { service_type: 'taxi', pickup: PARLIAMENT, dropoff: YOW }, tok.courier)).statusCode).toBe(403);
    });
    it('stores a taxi trip with the quote snapshot', async () => {
      const res = await post('/v1/trips', { service_type: 'taxi', operator_type: 'taxi', pickup: LAC_LEAMY, dropoff: YOW, requested_at: DAY }, tok.rider);
      expect(res.statusCode).toBe(201);
      const trip = res.json();
      expect(trip.status).toBe('requested');
      const row = (await db.query('SELECT fees_cents, tax_breakdown, quote FROM trips WHERE id = $1', [trip.id])).rows[0];
      expect(row.fees_cents).toBe(90);
      expect(Object.keys(row.tax_breakdown)).toEqual(['GST', 'QST']);
      await db.query('DELETE FROM trips WHERE id = $1', [trip.id]);
    });
    it('stores parcels with a hashed delivery PIN shown once', async () => {
      const res = await post('/v1/trips', {
        service_type: 'parcel', pickup: PARLIAMENT, dropoff: LAC_LEAMY, requested_at: DAY,
        parcel: { size: 'small', weight_kg: 1.2, recipient_name: 'Marie', recipient_phone: '819-555-0100' },
      }, tok.rider);
      expect(res.statusCode).toBe(201);
      const pin = res.json().delivery_pin;
      expect(pin).toMatch(/^\d{4}$/);
      const p = (await db.query(`SELECT otp_hash = crypt($2, otp_hash) AS ok, otp_hash <> $2 AS hashed FROM parcels WHERE trip_id = $1`, [res.json().id, pin])).rows[0];
      expect(p).toEqual({ ok: true, hashed: true });
      await db.query('DELETE FROM trips WHERE id = $1', [res.json().id]);
    });
    it('rejects a parcel request without parcel details', async () => {
      expect((await post('/v1/trips', { service_type: 'parcel', pickup: PARLIAMENT, dropoff: YOW }, tok.rider)).statusCode).toBe(400);
    });
  });

  describe('driver profile and onboarding submission', () => {
    it('GET /v1/drivers/me returns capability flags', async () => {
      const res = await app.inject({ url: '/v1/drivers/me', headers: tok.courier });
      expect(res.json()).toMatchObject({ driver_class: 'delivery_only', can_drive_taxi: false, can_deliver_parcel: true });
    });
    it('validates a submission against the form for that location', async () => {
      const res = await post('/v1/onboarding/submissions', { ...PARLIAMENT, class: 'taxi_and_delivery', values: { hst_number: 'abc' } });
      expect(res.json().jurisdiction_code).toBe('CA-ON-OTTAWA');
      expect(res.json().errors).toContainEqual({ key: 'hst_number', code: 'pattern' });
    });
  });

  describe('admin', () => {
    it('refuses requests without a staff sign-in', async () => {
      expect((await app.inject({ url: '/v1/admin/tariffs' })).statusCode).toBe(401);
      expect((await app.inject({ url: '/v1/admin/tariffs', headers: tok.rider })).statusCode).toBe(403);
      expect((await app.inject({ url: '/v1/admin/tariffs', headers: tok.taxi })).statusCode).toBe(403);
    });
    it('lists tariffs', async () => {
      const res = await app.inject({ url: '/v1/admin/tariffs', headers: tok.admin });
      expect(res.json().map((t: any) => t.jurisdiction_code)).toEqual(expect.arrayContaining(['CA-QC', 'CA-ON-OTTAWA', 'CA']));
    });
    it('unlocks taxi only when the last required Ottawa document is verified', async () => {
      await db.query('UPDATE drivers SET taxi_approved = false, active_mode = $2 WHERE id = $1', [ids.taxi, 'offline']);
      const ott = (await db.query(`SELECT id FROM jurisdictions WHERE code = 'CA-ON-OTTAWA'`)).rows[0].id;
      const keys = ['on_class_g_license', 'ottawa_vfh_driver_license', 'accessible_taxi_training', 'vulnerable_sector_check', 'driving_abstract', 'mto_safety_cert', 'liability_insurance_2m'];
      const permitIds: string[] = [];
      for (const k of keys) {
        permitIds.push((await db.query(`INSERT INTO driver_permits (driver_id, jurisdiction_id, permit_type, expires_at) VALUES ($1, $2, $3, '2030-01-01') RETURNING id`, [ids.taxi, ott, k])).rows[0].id);
      }
      const verify = (id: string) => post(`/v1/admin/permits/${id}/verify`, { decision: 'verified' }, tok.admin);
      const pending = await app.inject({ url: '/v1/admin/permits', headers: tok.admin });
      expect(pending.json().filter((p: any) => p.driver_id === ids.taxi)).toHaveLength(keys.length);
      for (const id of permitIds.slice(0, -1)) expect((await verify(id)).json().taxi_unlocked).toBe(false);
      expect((await verify(permitIds.at(-1)!)).json().taxi_unlocked).toBe(true);
      expect((await db.query('SELECT taxi_approved FROM drivers WHERE id = $1', [ids.taxi])).rows[0].taxi_approved).toBe(true);
      await db.query('DELETE FROM driver_permits WHERE driver_id = $1', [ids.taxi]);
    });
  });

  describe('GET /v1/onboarding/schema', () => {
    it('serves the Quebec taxi form for a Gatineau location', async () => {
      const res = await app.inject({ url: `/v1/onboarding/schema?lat=${LAC_LEAMY.lat}&lng=${LAC_LEAMY.lng}&class=taxi_and_delivery` });
      expect(res.json().jurisdiction_code).toBe('CA-QC');
    });
    it('serves the Ottawa taxi form for an Ottawa location', async () => {
      const res = await app.inject({ url: `/v1/onboarding/schema?lat=${PARLIAMENT.lat}&lng=${PARLIAMENT.lng}&class=taxi_and_delivery` });
      expect(res.json().jurisdiction_code).toBe('CA-ON-OTTAWA');
    });
    it('falls back to the national courier form for delivery-only', async () => {
      const res = await app.inject({ url: `/v1/onboarding/schema?lat=${PARLIAMENT.lat}&lng=${PARLIAMENT.lng}&class=delivery_only` });
      expect(res.json().capabilities_granted.can_drive_taxi).toBe(false);
    });
  });

  describe('driver document photos', () => {
    const as = (driver: string) => (driver === ids.taxi ? tok.taxi : tok.courier);
    const OTTAWA_DOCS = ['on_class_g_license', 'ottawa_vfh_driver_license', 'accessible_taxi_training', 'vulnerable_sector_check', 'driving_abstract', 'mto_safety_cert', 'liability_insurance_2m'];
    const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
    const today = new Date().toISOString().slice(0, 10);

    async function upload(field: string, driver = ids.taxi, body = JPEG) {
      const res = await post('/v1/drivers/me/documents/upload-url', { field_key: field, content_type: 'image/jpeg' }, as(driver));
      expect(res.statusCode).toBe(200);
      const up = res.json();
      const put = await app.inject({ method: 'PUT', url: up.url, headers: up.headers, payload: body });
      expect(put.statusCode).toBe(200);
      return up.storage_key as string;
    }
    async function submitOttawa(overrides: Record<string, unknown> = {}, driver = ids.taxi) {
      const values: Record<string, unknown> = { hst_number: '123456789RT0001' };
      for (const k of OTTAWA_DOCS) values[k] = { storage_key: await upload(k, driver), issued_at: today };
      return post('/v1/onboarding/submissions', { ...PARLIAMENT, class: 'taxi_and_delivery', values: { ...values, ...overrides } }, as(driver));
    }

    beforeAll(async () => {
      await db.query('DELETE FROM driver_permits WHERE driver_id = $1', [ids.taxi]);
      await db.query(`UPDATE drivers SET active_mode = 'offline', taxi_approved = false WHERE id = $1`, [ids.taxi]);
    });
    afterAll(async () => { await db.query('DELETE FROM driver_permits WHERE driver_id = ANY($1)', [[ids.taxi, ids.courier]]); });

    it('hands out upload URLs only to a known driver, for allowed file types', async () => {
      expect((await post('/v1/drivers/me/documents/upload-url', { field_key: 'x', content_type: 'image/jpeg' })).statusCode).toBe(401);
      expect((await post('/v1/drivers/me/documents/upload-url', { field_key: 'x', content_type: 'text/html' }, tok.taxi)).statusCode).toBe(400);
      expect((await post('/v1/drivers/me/documents/upload-url', { field_key: '../x', content_type: 'image/jpeg' }, tok.taxi)).statusCode).toBe(400);
      expect((await post('/v1/drivers/me/documents/upload-url', { field_key: 'x', content_type: 'image/jpeg' }, tok.rider)).statusCode).toBe(403);
      const up = (await post('/v1/drivers/me/documents/upload-url', { field_key: 'mto_safety_cert', content_type: 'application/pdf' }, tok.taxi)).json();
      expect(up.storage_key).toMatch(new RegExp(`^drivers/${ids.taxi}/mto_safety_cert/[0-9a-f-]+\\.pdf$`));
    });

    it('rejects tampered, expired-type or wrong content-type uploads', async () => {
      const up = (await post('/v1/drivers/me/documents/upload-url', { field_key: 'x', content_type: 'image/jpeg' }, tok.taxi)).json();
      const tampered = up.url.slice(0, -2) + (up.url.endsWith('A') ? 'BB' : 'AA');
      expect((await app.inject({ method: 'PUT', url: tampered, headers: up.headers, payload: JPEG })).statusCode).toBe(403);
      expect((await app.inject({ method: 'PUT', url: up.url, headers: { 'content-type': 'image/png' }, payload: JPEG })).statusCode).toBe(400);
      expect((await app.inject({ method: 'GET', url: up.url })).statusCode).toBe(403); // an upload URL cannot be used to read
    });

    it('refuses a storage key that belongs to another driver or was never uploaded', async () => {
      const other = await upload('on_class_g_license', ids.courier);
      let res = await submitOttawa({ on_class_g_license: { storage_key: other, issued_at: today } });
      expect(res.json().errors).toEqual([{ key: 'on_class_g_license', code: 'invalid_storage_key' }]);
      res = await submitOttawa({ driving_abstract: { storage_key: `drivers/${ids.taxi}/driving_abstract/nope.jpg`, issued_at: today } });
      expect(res.json().errors).toEqual([{ key: 'driving_abstract', code: 'upload_missing' }]);
      expect((await db.query('SELECT count(*)::int AS n FROM driver_permits WHERE driver_id = $1', [ids.taxi])).rows[0].n).toBe(0);
    });

    it('refuses a submission for a class the driver does not hold', async () => {
      const res = await post('/v1/onboarding/submissions', { ...PARLIAMENT, class: 'taxi_and_delivery', values: {} }, tok.courier);
      expect(res.json().errors.length).toBeGreaterThan(0); // invalid forms are never stored
      const values: Record<string, unknown> = { delivery_mode: 'bicycle' };
      for (const k of ['drivers_license_or_id', 'standard_criminal_check']) values[k] = { storage_key: await upload(k, ids.courier), issued_at: today };
      const wrong = await post('/v1/onboarding/submissions', { ...PARLIAMENT, class: 'taxi_and_delivery', values: { hst_number: '123456789RT0001' } }, tok.courier);
      expect(wrong.statusCode).toBe(200); // still invalid: missing documents
      const ok = await post('/v1/onboarding/submissions', { ...PARLIAMENT, class: 'delivery_only', values }, tok.courier);
      expect(ok.json().documents).toHaveLength(2);
    });

    it('stores the photos as pending permits, lets an admin view and approve them, and unlocks taxi on the last one', async () => {
      const res = await submitOttawa();
      expect(res.statusCode).toBe(200);
      expect(res.json().errors).toEqual([]);
      const docs = res.json().documents as { id: string; permit_type: string }[];
      expect(docs.map((d) => d.permit_type).sort()).toEqual([...OTTAWA_DOCS].sort());

      const queue = (await app.inject({ url: '/v1/admin/permits', headers: tok.admin })).json().filter((p: any) => p.driver_id === ids.taxi);
      expect(queue).toHaveLength(OTTAWA_DOCS.length);
      expect(queue[0]).toMatchObject({ has_document: true, content_type: 'image/jpeg' });

      expect((await app.inject({ url: `/v1/admin/permits/${docs[0]!.id}/document` })).statusCode).toBe(401);
      expect((await app.inject({ url: `/v1/admin/permits/${docs[0]!.id}/document`, headers: tok.taxi })).statusCode).toBe(403); // drivers cannot view the queue
      const view = (await app.inject({ url: `/v1/admin/permits/${docs[0]!.id}/document`, headers: tok.admin })).json();
      const file = await app.inject({ url: view.url });
      expect(file.statusCode).toBe(200);
      expect(file.headers['content-type']).toBe('image/jpeg');
      expect(file.headers['cache-control']).toBe('private, no-store');
      expect(file.rawPayload.equals(JPEG)).toBe(true);

      // Reject one with a reason; the driver sees it and re-takes the photo.
      const rejected = docs.find((d) => d.permit_type === 'driving_abstract')!;
      await post(`/v1/admin/permits/${rejected.id}/verify`, { decision: 'rejected', note: 'Photo floue' }, tok.admin);
      const mine = (await app.inject({ url: '/v1/drivers/me/documents', headers: tok.taxi })).json();
      expect(mine.find((d: any) => d.permit_type === 'driving_abstract')).toMatchObject({ verified_status: 'rejected', review_note: 'Photo floue' });

      // Re-submitting keeps the already pending ones and adds the new photo.
      const again = await submitOttawa();
      const pending = (await db.query(`SELECT id, permit_type FROM driver_permits WHERE driver_id = $1 AND verified_status = 'pending'`, [ids.taxi])).rows;
      expect(pending).toHaveLength(OTTAWA_DOCS.length);
      expect(again.json().documents).toHaveLength(OTTAWA_DOCS.length);

      const verify = (id: string) => post(`/v1/admin/permits/${id}/verify`, { decision: 'verified', expires_at: '2030-01-01' }, tok.admin);
      for (const p of pending.slice(0, -1)) expect((await verify(p.id)).json().taxi_unlocked).toBe(false);
      expect((await verify(pending.at(-1)!.id)).json().taxi_unlocked).toBe(true);
      expect((await app.inject({ url: '/v1/drivers/me', headers: tok.taxi })).json().can_drive_taxi).toBe(true);
      const exp = (await db.query(`SELECT DISTINCT to_char(expires_at, 'YYYY-MM-DD') AS e FROM driver_permits WHERE driver_id = $1 AND verified_status = 'verified'`, [ids.taxi])).rows;
      expect(exp).toEqual([{ e: '2030-01-01' }]);
    });

    it('keeps the verified document valid while its renewal is reviewed, then replaces it', async () => {
      const key = await upload('mto_safety_cert');
      const values: Record<string, unknown> = { hst_number: '123456789RT0001' };
      const current = (await db.query(`SELECT permit_type, storage_key FROM driver_permits WHERE driver_id = $1 AND verified_status = 'verified'`, [ids.taxi])).rows;
      for (const r of current) values[r.permit_type] = { storage_key: r.storage_key, issued_at: today };
      values.mto_safety_cert = { storage_key: key, issued_at: today };
      const res = await post('/v1/onboarding/submissions', { ...PARLIAMENT, class: 'taxi_and_delivery', values }, tok.taxi);
      const renewal = res.json().documents.find((d: any) => d.permit_type === 'mto_safety_cert');
      expect(renewal.verified_status).toBe('pending');
      const statuses = (await db.query(`SELECT verified_status FROM driver_permits WHERE driver_id = $1 AND permit_type = 'mto_safety_cert' ORDER BY created_at`, [ids.taxi])).rows.map((r) => r.verified_status);
      expect(statuses).toContain('verified');
      expect(statuses).toContain('pending');

      expect((await post(`/v1/admin/permits/${renewal.id}/verify`, { decision: 'verified' }, tok.admin)).json().taxi_unlocked).toBe(true);
      const after = (await db.query(`SELECT verified_status, count(*)::int AS n FROM driver_permits WHERE driver_id = $1 AND permit_type = 'mto_safety_cert' GROUP BY 1`, [ids.taxi])).rows;
      expect(Object.fromEntries(after.map((r) => [r.verified_status, r.n]))).toMatchObject({ verified: 1 });
    });
  });
});
