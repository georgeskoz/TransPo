// Daily vehicle inspection (Pro Taxi): checklist, certification, defect report, taxi mode blocked without a
// valid certification, expiry during a shift, records that never change, staff lists. Needs DATABASE_URL.
// Ids 1e5e0000-..., phones +1819555064x, VIN ...064.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applicableItems, certificateText, INSPECTION_ITEMS, inspectionDate, permitFieldKeys } from '@transpo/onboarding';
import { buildApp, createPool, type RouteProvider } from '../src/app';
import { bundledSchema } from '../src/schemas';
import { expireInspections } from '../src/inspections';
import { staffLogin } from './staff-login';
import { certifyInspection, purgeInspections } from './inspection-helper';

const url = process.env.DATABASE_URL;
const fixedRoute: RouteProvider = { async route() { return { distance_m: 6_000, duration_s: 720 }; } };

const DRIVER_USER = '1e5e0000-0000-0000-0000-000000000001';
const STAFF = '1e5e0000-0000-0000-0000-000000000002';
const DRIVER = '1e5e0000-0000-0000-0000-0000000000d1';
const PHONE = '+18195550641';
const STAFF_EMAIL = 'inspection-staff@transpo.test';
const VIN = '2T1BURHE5JC000064';

describe('inspection checklist and certificate text', () => {
  it('asks the electric item only for electric cars and the adapted item only for adapted cars', () => {
    const codes = (v: { engine_type: string; category: string }) => applicableItems(v).map((i) => i.code);
    expect(codes({ engine_type: 'gasoline', category: 'sedan' })).not.toContain('ev_battery');
    expect(codes({ engine_type: 'gasoline', category: 'sedan' })).not.toContain('adapted_equipment');
    expect(codes({ engine_type: 'electric', category: 'sedan' })).toContain('ev_battery');
    expect(codes({ engine_type: 'hybrid', category: 'adapted' })).toContain('adapted_equipment');
    expect(codes({ engine_type: 'electric', category: 'accessible' })).toHaveLength(INSPECTION_ITEMS.length);
  });

  it('writes Mr. Kozah’s certificate with the real name, date and plate, in French and English', () => {
    const items = Object.fromEntries(INSPECTION_ITEMS.map((i) => [i.code, i.scope === 'all' ? 'ok' : 'na'])) as Record<string, 'ok' | 'na' | 'defect'>;
    const at = new Date('2026-12-13T12:00:00Z');
    const fr = certificateText('fr', { operator: 'Pro Taxi', driverName: 'Camille Tremblay', date: inspectionDate(at, 'fr'), plate: 'ABC 123', items });
    expect(fr).toContain('Pro Taxi. Je, Camille Tremblay, certifie avoir effectué une vérification de base du véhicule');
    expect(fr).toContain('article 55 de la Loi');
    expect(fr).toContain('le 13 décembre 2026');
    expect(fr).toContain('plaque no ABC 123');
    expect(fr).toContain('aucune défectuosité aux éléments suivants : niveau du liquide de frein');
    expect(fr).toContain('Sans objet pour ce véhicule');
    const en = certificateText('en', { operator: 'Pro Taxi', driverName: 'Camille Tremblay', date: inspectionDate(at, 'en'), plate: 'ABC 123', items });
    expect(en).toContain('I, Camille Tremblay, certify that I performed a basic inspection of the vehicle I will be using to provide trips on the TransPo platform, pursuant to section 55 of the Act.');
    expect(en).toContain('on December 13, 2026, I inspected the active vehicle on my Pro Taxi account with plate # ABC 123 and found no defects to the following: brake fluid level');
    expect(en).toContain('horn, rear view mirrors and dome light for taxi.');
    const bad = certificateText('en', { operator: 'Pro Taxi', driverName: 'C', date: 'x', plate: 'P', items: { ...items, horn: 'defect' } });
    expect(bad).toContain('found one or more defects to the following: horn.');
  });
});

describe.skipIf(!url)('daily vehicle inspection (PostGIS)', () => {
  const db = createPool(url);
  const app = buildApp({ db, routes: fixedRoute, push: null, auth: { secret: 'test-secret-test-secret-test-secret-1234', sender: { async send() {} }, exposeCodes: true } });
  const h: Record<'driver' | 'staff', Record<string, string>> = { driver: {}, staff: {} };
  const post = (path: string, payload: object, headers: Record<string, string>) => app.inject({ method: 'POST', url: path, payload, headers });
  const get = (path: string, headers: Record<string, string>) => app.inject({ method: 'GET', url: path, headers });
  const form = async () => (await get('/v1/drivers/me/inspection', h.driver)).json();
  const allOk = (f: any) => Object.fromEntries(f.items.filter((i: any) => i.applies).map((i: any) => [i.code, 'ok']));

  async function cleanup() {
    await purgeInspections(db, [DRIVER]);
    await db.query(`DELETE FROM driver_shifts WHERE driver_id = $1`, [DRIVER]).catch(() => undefined);
    await db.query(`DELETE FROM drivers WHERE id = $1`, [DRIVER]);
    await db.query(`DELETE FROM vehicles WHERE vin = $1`, [VIN]);
  }

  beforeAll(async () => {
    await app.ready();
    await cleanup();
    await db.query(`DELETE FROM otp_challenges WHERE destination = ANY($1)`, [[PHONE, STAFF_EMAIL]]);
    await db.query(`UPDATE users SET phone_e164 = NULL WHERE phone_e164 = $1 AND id <> $2`, [PHONE, DRIVER_USER]);
    await db.query(`UPDATE users SET email = NULL WHERE lower(email) = $1 AND id <> $2`, [STAFF_EMAIL, STAFF]);
    await db.query(`INSERT INTO users (id, phone_e164, email, full_name) VALUES ($1, $3, NULL, 'Camille Tremblay'), ($2, NULL, $4, 'Inspection Staff')
      ON CONFLICT (id) DO UPDATE SET phone_e164 = EXCLUDED.phone_e164, email = EXCLUDED.email, full_name = EXCLUDED.full_name`,
      [DRIVER_USER, STAFF, PHONE, STAFF_EMAIL]);
    await db.query(`INSERT INTO staff_members (user_id) VALUES ($1) ON CONFLICT DO NOTHING`, [STAFF]);
    // An electric, adapted taxi on the Quebec register: every item of the checklist applies.
    const car = (await db.query(`INSERT INTO vehicles (owner_name, plate, vin, make, model, model_year, engine_type, category, has_domelight, registered_at)
      VALUES ('Camille Tremblay', 'FTX 064', $1, 'Kia', 'Niro EV', 2024, 'electric', 'adapted', true, now()) RETURNING id`, [VIN])).rows[0].id;
    await db.query(`INSERT INTO drivers (id, user_id, driver_class, taxi_approved, status, active_mode, current_vehicle_id)
      VALUES ($1, $2, 'taxi_and_delivery', true, 'approved', 'offline', $3)`, [DRIVER, DRIVER_USER, car]);
    const schema = bundledSchema(['CA-QC'], 'taxi_and_delivery')!;
    const j = (await db.query(`SELECT id FROM jurisdictions WHERE code = 'CA-QC'`)).rows[0];
    for (const key of permitFieldKeys(schema)) {
      await db.query(`INSERT INTO driver_permits (driver_id, jurisdiction_id, permit_type, verified_status) VALUES ($1, $2, $3, 'verified')`, [DRIVER, j.id, key]);
    }
    const { challenge_id, dev_code } = (await app.inject({ method: 'POST', url: '/v1/auth/otp/start', payload: { phone: PHONE, role: 'driver' } })).json();
    h.driver = { authorization: `Bearer ${(await app.inject({ method: 'POST', url: '/v1/auth/otp/verify', payload: { challenge_id, code: dev_code } })).json().access_token}` };
    h.staff = { authorization: `Bearer ${(await staffLogin(app, db, STAFF_EMAIL)).json().access_token}` };
  });

  afterAll(async () => {
    await app.live.dispatcher.settle();
    await cleanup();
    await app.close();
    await db.end();
  });

  it('shows the checklist for the car on file, with the driver’s name, today’s date and the plate', async () => {
    const f = await form();
    expect(f).toMatchObject({ required: true, valid_hours: 24, operator_name: 'Pro Taxi', status: 'missing', driver_name: 'Camille Tremblay', vehicle: { plate: 'FTX 064' }, text_version: 'v1' });
    expect(f.items.every((i: any) => i.applies)).toBe(true);
    expect(f.certificate.fr).toContain('Je, Camille Tremblay, certifie');
    expect(f.certificate.fr).toContain('plaque no FTX 064');
    expect(f.certificate.fr).toContain(f.date.fr);
    expect(f.certificate.en).toContain('dome light for taxi, battery charge state (electric vehicle) and ramp, platform lift and anchorages (adapted vehicle).');
  });

  it('keeps the driver out of taxi mode until the inspection is certified', async () => {
    const r = await post('/v1/drivers/me/mode', { mode: 'taxi' }, h.driver);
    expect(r.statusCode).toBe(403);
    expect(r.json().error).toBe('inspection_required');
    expect((await post('/v1/drivers/me/mode', { mode: 'parcel' }, h.driver)).statusCode).toBe(200);
    const blocked = (await get('/v1/admin/inspections', h.staff)).json().blocked.find((d: any) => d.driver_id === DRIVER);
    expect(blocked).toMatchObject({ status: 'missing', plate: 'FTX 064' });
  });

  it('refuses an incomplete checklist, an old text, or a missing "I certify"', async () => {
    const f = await form();
    const items = allOk(f);
    delete items.horn;
    expect((await post('/v1/drivers/me/inspection', { items, locale: 'fr', text_version: 'v1', certify: true }, h.driver)).json()).toMatchObject({ error: 'inspection_incomplete', item: 'horn' });
    expect((await post('/v1/drivers/me/inspection', { items: allOk(f), locale: 'fr', text_version: 'v0', certify: true }, h.driver)).json().error).toBe('inspection_text_changed');
    expect((await post('/v1/drivers/me/inspection', { items: allOk(f), locale: 'fr', text_version: 'v1' }, h.driver)).statusCode).toBe(400);
  });

  it('a defect report blocks taxi and shows up for staff, who can note what was done', async () => {
    const f = await form();
    const r = await post('/v1/drivers/me/inspection', { items: { ...allOk(f), horn: 'defect' }, defect_note: 'Klaxon muet', locale: 'fr', text_version: 'v1', certify: true }, h.driver);
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({ result: 'defects', valid_until: null });
    expect(r.json().certificate_text).toContain('une ou des défectuosités aux éléments suivants : klaxon.');
    expect(r.json().certificate_text).toContain('Note : Klaxon muet');
    expect((await form()).status).toBe('defect');
    expect((await post('/v1/drivers/me/mode', { mode: 'both' }, h.driver)).json().error).toBe('vehicle_defect_reported');

    const list = (await get('/v1/admin/inspections', h.staff)).json();
    expect(list.blocked.find((d: any) => d.driver_id === DRIVER)).toMatchObject({ status: 'defect' });
    const report = list.defects.find((d: any) => d.id === r.json().id);
    expect(report).toMatchObject({ driver_name: 'Camille Tremblay', plate: 'FTX 064', defect_note: 'Klaxon muet', review_note: null });
    expect((await post(`/v1/admin/inspections/${report.id}/review`, { note: 'Réparé au garage' }, h.staff)).statusCode).toBe(200);
    expect((await get(`/v1/admin/inspections/${report.id}`, h.staff)).json()).toMatchObject({ review_note: 'Réparé au garage', reviewed_by_name: 'Inspection Staff' });
  });

  it('a certification without defects opens taxi mode for 24 hours', async () => {
    const r = await certifyInspection((o) => app.inject(o), h.driver, { locale: 'en' });
    expect(r.statusCode).toBe(201);
    expect(r.json().result).toBe('passed');
    const hours = (Date.parse(r.json().valid_until) - Date.parse(r.json().certified_at)) / 3_600_000;
    expect(hours).toBe(24);
    expect(r.json().certificate_text).toContain('with plate # FTX 064 and found no defects to the following');
    expect((await form()).status).toBe('valid');
    expect((await post('/v1/drivers/me/mode', { mode: 'both' }, h.driver)).statusCode).toBe(200);
    expect((await get('/v1/admin/inspections', h.staff)).json().blocked.some((d: any) => d.driver_id === DRIVER)).toBe(false);
    // Online for taxi: renewing early is fine, and keeps the driver online for 24 more hours.
    expect((await certifyInspection((o) => app.inject(o), h.driver)).statusCode).toBe(201);
    expect((await db.query(`SELECT active_mode FROM drivers WHERE id = $1`, [DRIVER])).rows[0].active_mode).toBe('both');
    const history = (await get(`/v1/admin/drivers/${DRIVER}/inspections`, h.staff)).json();
    expect(history).toMatchObject({ required: true, status: 'valid' });
    expect(history.history.map((x: any) => x.result)).toEqual(['passed', 'passed', 'defects']);
  });

  it('keeps every record exactly as signed', async () => {
    await expect(db.query(`UPDATE vehicle_inspections SET plate = 'XXX' WHERE driver_id = $1`, [DRIVER])).rejects.toThrow(/cannot be changed/);
    await expect(db.query(`DELETE FROM vehicle_inspections WHERE driver_id = $1`, [DRIVER])).rejects.toThrow(/kept 6 years/);
    await expect(db.query(`DELETE FROM drivers WHERE id = $1`, [DRIVER])).rejects.toThrow(/kept 6 years/);
  });

  it('when the certification runs out during a shift, the driver leaves taxi mode', async () => {
    // Replace the records with one signed 25 hours ago (test clean-up only: records never change otherwise).
    await purgeInspections(db, [DRIVER]);
    await db.query(
      `INSERT INTO vehicle_inspections (driver_id, vehicle_id, driver_name, plate, operator_name, result, items, text_version, locale, certificate_text, inspection_date, certified_at, valid_until)
       SELECT id, current_vehicle_id, 'Camille Tremblay', 'FTX 064', 'Pro Taxi', 'passed', '[]', 'v1', 'fr', 'x', current_date - 1, now() - interval '25 hours', now() - interval '1 hour'
         FROM drivers WHERE id = $1`, [DRIVER]);
    const left: string[] = [];
    await expireInspections(db, async (id, mode) => { if (id === DRIVER) left.push(mode); });
    expect(left).toEqual(['parcel']);
    expect((await form()).status).toBe('expired');
    expect((await post('/v1/drivers/me/mode', { mode: 'taxi' }, h.driver)).json().error).toBe('inspection_expired');
    expect((await app.live.dispatcher.loadProfile(DRIVER))?.can_drive_taxi).toBe(false);
  });

  it('staff see each market’s inspection rule in the settings', async () => {
    const qc = (await get('/v1/admin/markets', h.staff)).json().markets.find((m: any) => m.market === 'CA-QC');
    expect(qc.inspection).toEqual({ required: true, valid_hours: 24 });
  });
});
