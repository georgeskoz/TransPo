// Integration tests against a real PostgreSQL + PostGIS database (migrated + seeded).
// Run with DATABASE_URL set; skipped otherwise.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, createPool, type RouteProvider } from '../src/app.js';

const url = process.env.DATABASE_URL;
const fixedRoute: RouteProvider = { async route() { return { distance_m: 10_000, duration_s: 900 }; } };

const LAC_LEAMY = { lat: 45.4416, lng: -75.7314 };
const PARLIAMENT = { lat: 45.4236, lng: -75.7009 };
const YOW = { lat: 45.3225, lng: -75.6692 };
const DAY = '2026-12-07T15:00:00Z'; // 10:00 in Gatineau/Ottawa
const NIGHT = '2026-12-08T04:30:00Z'; // 23:30

describe.skipIf(!url)('API (PostGIS)', () => {
  const db = createPool(url);
  const app = buildApp({ db, routes: fixedRoute });
  const ids = { courier: '20000000-0000-0000-0000-000000000001', taxi: '20000000-0000-0000-0000-000000000002' };

  beforeAll(async () => {
    await db.query(`INSERT INTO users (id) VALUES ('10000000-0000-0000-0000-0000000000a1'), ('10000000-0000-0000-0000-0000000000a2') ON CONFLICT DO NOTHING`);
    await db.query(`DELETE FROM drivers WHERE id = ANY($1)`, [[ids.courier, ids.taxi]]);
    await db.query(`INSERT INTO drivers (id, user_id, driver_class, status) VALUES
      ($1, '10000000-0000-0000-0000-0000000000a1', 'delivery_only', 'approved'),
      ($2, '10000000-0000-0000-0000-0000000000a2', 'taxi_and_delivery', 'approved')`, [ids.courier, ids.taxi]);
  });
  afterAll(async () => {
    await db.query(`DELETE FROM drivers WHERE id = ANY($1)`, [[ids.courier, ids.taxi]]);
    await app.close();
    await db.end();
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

    it('prices an Ottawa pickup with HST and the PTC accessibility fee for app trips', async () => {
      const res = await post('/v1/quotes', { service_type: 'taxi', operator_type: 'ptc', pickup: PARLIAMENT, dropoff: LAC_LEAMY, requested_at: DAY, expected_wait_seconds: 240 });
      const body = res.json();
      expect(body.jurisdiction[0]).toBe('CA-ON-OTTAWA');
      expect(body.estimate.taxes).toEqual([expect.objectContaining({ code: 'HST', amount_cents: 349 })]);
      expect(body.estimate.total_before_tip_cents).toBe(2686 + 349 + 10);
    });

    it('prices parcels from the national parcel tariff with local tax and no passenger fees', async () => {
      const res = await post('/v1/quotes', { service_type: 'parcel', pickup: LAC_LEAMY, dropoff: PARLIAMENT, requested_at: DAY });
      const body = res.json();
      expect(body.estimate.fees).toEqual([]);
      expect(body.estimate.taxes.map((t: any) => t.code)).toEqual(['GST', 'QST']);
      expect(body.estimate.fare_cents).toBe(450 + 1450);
    });

    it('refuses pickups outside the service area and bad input', async () => {
      expect((await post('/v1/quotes', { service_type: 'taxi', pickup: { lat: 43.65, lng: -79.38 }, dropoff: YOW })).statusCode).toBe(422);
      expect((await post('/v1/quotes', { service_type: 'boat', pickup: YOW, dropoff: YOW })).statusCode).toBe(400);
    });
  });

  describe('POST /v1/drivers/me/mode', () => {
    it('returns 403 when a delivery-only driver asks for taxi or both', async () => {
      for (const mode of ['taxi', 'both']) {
        const res = await post('/v1/drivers/me/mode', { mode }, { 'x-driver-id': ids.courier });
        expect(res.statusCode).toBe(403);
        expect(res.json().error).toBe('taxi_not_permitted');
      }
      expect((await post('/v1/drivers/me/mode', { mode: 'parcel' }, { 'x-driver-id': ids.courier })).json().active_mode).toBe('parcel');
    });

    it('keeps taxi locked until documents are verified, then allows it', async () => {
      const res = await post('/v1/drivers/me/mode', { mode: 'taxi' }, { 'x-driver-id': ids.taxi });
      expect(res.json().error).toBe('taxi_not_approved');
      await db.query('UPDATE drivers SET taxi_approved = true WHERE id = $1', [ids.taxi]);
      expect((await post('/v1/drivers/me/mode', { mode: 'both' }, { 'x-driver-id': ids.taxi })).json().active_mode).toBe('both');
    });

    it('database constraints block taxi mode even if the API check is bypassed', async () => {
      await expect(db.query(`UPDATE drivers SET active_mode = 'taxi' WHERE id = $1`, [ids.courier])).rejects.toThrow(/chk_taxi_mode_requires_approval/);
      await expect(db.query(`UPDATE drivers SET taxi_approved = true WHERE id = $1`, [ids.courier])).rejects.toThrow(/chk_taxi_requires_class/);
    });

    it('requires authentication', async () => {
      expect((await post('/v1/drivers/me/mode', { mode: 'parcel' })).statusCode).toBe(401);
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
});
