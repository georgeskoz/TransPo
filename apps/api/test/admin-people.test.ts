// Staff tools about people: driver profile, disable / enable an account, staff list. Needs DATABASE_URL.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, createPool, type RouteProvider } from '../src/app';
import { staffLogin } from './staff-login';

const url = process.env.DATABASE_URL;
const fixedRoute: RouteProvider = { async route() { return { distance_m: 5_000, duration_s: 600 }; } };

const U = {
  rider: '10000000-0000-0000-0000-0000000005c1',
  driver: '10000000-0000-0000-0000-0000000005c2',
  admin: '10000000-0000-0000-0000-0000000005c3',
  reviewer: '10000000-0000-0000-0000-0000000005c4',
};
const DRIVER = '20000000-0000-0000-0000-0000000005c2';
const TRIP = '30000000-0000-4000-8000-0000000005c1';
const VIN = '2T1BURHE5JC0PPL01';
const PHONE = { rider: '+18195550591', driver: '+18195550592' };
const EMAIL = { admin: 'people-admin@transpo.test', reviewer: 'people-reviewer@transpo.test', added: 'people-new@transpo.test' };

describe.skipIf(!url)('admin people tools (PostGIS)', () => {
  const db = createPool(url);
  const app = buildApp({ db, routes: fixedRoute, push: null, auth: { secret: 'test-secret-test-secret-test-secret-1234', sender: { async send() {} }, exposeCodes: true } });
  const h: Record<'admin' | 'reviewer' | 'rider', Record<string, string>> = { admin: {}, reviewer: {}, rider: {} };

  async function signIn(who: { phone?: string; email?: string }, role: 'rider' | 'admin') {
    if (role === 'admin') {
      const res = await staffLogin(app, db, who.email!);
      return { authorization: `Bearer ${res.json().access_token}`, refresh: res.json().refresh_token as string };
    }
    const { challenge_id, dev_code } = (await app.inject({ method: 'POST', url: '/v1/auth/otp/start', payload: { ...who, role } })).json();
    const res = await app.inject({ method: 'POST', url: '/v1/auth/otp/verify', payload: { challenge_id, code: dev_code } });
    return { authorization: `Bearer ${res.json().access_token}`, refresh: res.json().refresh_token as string };
  }
  const call = (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, headers = h.admin, payload?: object) =>
    app.inject({ method, url: path, headers: { authorization: headers.authorization! }, payload });

  async function cleanup() {
    await db.query(`DELETE FROM driver_transfers WHERE driver_id = $1`, [DRIVER]);
    await db.query(`DELETE FROM payments WHERE trip_id = $1`, [TRIP]);
    await db.query(`DELETE FROM trips WHERE id = $1`, [TRIP]);
    await db.query(`DELETE FROM driver_permits WHERE driver_id = $1`, [DRIVER]);
    await db.query(`DELETE FROM drivers WHERE id = $1`, [DRIVER]);
    await db.query(`DELETE FROM vehicles WHERE vin = $1`, [VIN]);
    const added = (await db.query(
      `SELECT id FROM users WHERE lower(email) = $1 UNION SELECT user_id FROM staff_members WHERE username = ANY($2)`,
      [EMAIL.added, ['nina.new', 'lock.test', 'compta.test', 'repart.test']])).rows.map((r) => r.id);
    const ids = [...Object.values(U), ...added];
    await db.query(`DELETE FROM staff_members WHERE user_id = ANY($1)`, [ids]);
    await db.query(`DELETE FROM auth_sessions WHERE user_id = ANY($1)`, [ids]);
    await db.query(`DELETE FROM users WHERE id = ANY($1)`, [ids]);
    await db.query(`DELETE FROM otp_challenges WHERE destination = ANY($1)`, [[...Object.values(PHONE), ...Object.values(EMAIL)]]);
  }

  beforeAll(async () => {
    await cleanup();
    const j = (await db.query(`SELECT id FROM jurisdictions WHERE code = 'CA-QC'`)).rows[0].id;
    const tariff = (await db.query(`SELECT id FROM tariff_profiles LIMIT 1`)).rows[0].id;
    const tax = (await db.query(`SELECT id FROM tax_profiles LIMIT 1`)).rows[0].id;
    await db.query(
      `INSERT INTO users (id, phone_e164, email, full_name) VALUES ($1, $5, NULL, 'Rose Peoplerider'), ($2, $6, NULL, 'Dina Peopledriver'),
              ($3, NULL, $7, 'Ada Admin'), ($4, NULL, $8, 'Rémi Reviewer')`,
      [U.rider, U.driver, U.admin, U.reviewer, PHONE.rider, PHONE.driver, EMAIL.admin, EMAIL.reviewer]);
    await db.query(`INSERT INTO staff_members (user_id, staff_role) VALUES ($1, 'super_admin'), ($2, 'reviewer')`, [U.admin, U.reviewer]);
    await db.query(`INSERT INTO drivers (id, user_id, driver_class, status, active_mode) VALUES ($1, $2, 'taxi_and_delivery', 'approved', 'parcel')`, [DRIVER, U.driver]);
    await db.query(`INSERT INTO driver_permits (driver_id, jurisdiction_id, permit_type, verified_status, expires_at) VALUES ($1, $2, 'saaq_class_4c', 'verified', '2027-06-30'), ($1, $2, 'insurance', 'pending', NULL)`, [DRIVER, j]);
    await db.query(
      `INSERT INTO trips (id, service_type, customer_id, driver_id, jurisdiction_id, tariff_id, tax_profile_id, pickup_point, dropoff_point,
                          status, total_cents, charged_cents, platform_fee_cents, requested_at, completed_at)
       VALUES ($1, 'taxi', $2, $3, $4, $5, $6, 'SRID=4326;POINT(-75.72 45.43)', 'SRID=4326;POINT(-75.70 45.44)',
               'completed', 2000, 2300, 500, now() - interval '2 days', now() - interval '2 days' + interval '20 minutes')`,
      [TRIP, U.rider, DRIVER, j, tariff, tax]);
    h.admin = await signIn({ email: EMAIL.admin }, 'admin');
    h.reviewer = await signIn({ email: EMAIL.reviewer }, 'admin');
    h.rider = await signIn({ phone: PHONE.rider }, 'rider');
  });

  afterAll(async () => { await cleanup(); await app.close(); await db.end(); });

  it('is for staff only', async () => {
    expect((await call('GET', `/v1/admin/drivers/${DRIVER}`, h.rider)).statusCode).toBe(403);
    expect((await call('GET', '/v1/admin/staff', h.rider)).statusCode).toBe(403);
  });

  it('shows one driver with documents, trips and money', async () => {
    const r = await call('GET', `/v1/admin/drivers/${DRIVER}`);
    expect(r.statusCode).toBe(200);
    const p = r.json();
    expect(p.driver).toMatchObject({ id: DRIVER, user_id: U.driver, full_name: 'Dina Peopledriver', phone: PHONE.driver, status: 'approved' });
    expect(p.documents.map((d: any) => d.status).sort()).toEqual(['pending', 'verified']);
    expect(p.documents.find((d: any) => d.status === 'verified').expires_at).toBe('2027-06-30');
    expect(p.stats).toMatchObject({ completed: 1, completed_30d: 1, charged_30d_cents: 2300, fee_30d_cents: 500 });
    expect(p.payouts).toMatchObject({ paid_30d_cents: 0, held_cents: 0, failed: 0 });
    expect(p.vehicle).toBeNull();
    expect((await call('GET', '/v1/admin/drivers/20000000-0000-0000-0000-000000000000')).statusCode).toBe(404);
  });

  it('rates, counts offers and hours, keeps notes, history and the audit trail; hides documents and money by role', async () => {
    // The rider rates the finished trip once.
    const rate = (payload: object, who = h.rider) => call('POST', `/v1/trips/${TRIP}/rating`, who, payload);
    expect((await rate({ stars: 6 })).json().error).toBe('invalid_rating');
    expect((await rate({ stars: 4, comment: 'Très poli' })).statusCode).toBe(201);
    expect((await rate({ stars: 5 })).json().error).toBe('already_rated');
    expect((await rate({ stars: 5 }, h.admin)).statusCode).toBe(403);

    await db.query(
      `INSERT INTO driver_offers (trip_id, driver_id, result, offered_at) VALUES ($1, $2, 'accepted', now() - interval '2 days'),
              ($1, $2, 'declined', now() - interval '3 days'), ($1, $2, 'timeout', now() - interval '3 days'), ($1, $2, 'accepted', now() - interval '40 days')`,
      [TRIP, DRIVER]);
    await db.query(`INSERT INTO driver_shifts (driver_id, started_at, ended_at) VALUES ($1, now() - interval '2 days', now() - interval '2 days' + interval '3 hours')`, [DRIVER]);

    // Suspending with a reason and adding a note leave a trace.
    expect((await call('POST', `/v1/admin/drivers/${DRIVER}/status`, h.admin, { status: 'suspended', reason: 'Plainte client' })).statusCode).toBe(200);
    expect((await call('POST', `/v1/admin/drivers/${DRIVER}/notes`, h.admin, { note: '  ' })).json().error).toBe('note_required');
    const note = await call('POST', `/v1/admin/drivers/${DRIVER}/notes`, h.reviewer, { note: 'A appelé pour son assurance.' });
    expect(note.statusCode).toBe(201);
    expect(note.json()).toMatchObject({ kind: 'note', note: 'A appelé pour son assurance.' });

    const p = (await call('GET', `/v1/admin/drivers/${DRIVER}`)).json();
    expect(p.rating).toMatchObject({ average: 4, count: 1, count_30d: 1, by_stars: { 4: 1 } });
    expect(p.rating.comments[0]).toMatchObject({ stars: 4, comment: 'Très poli' });
    expect(p.offers).toMatchObject({ offered: 3, accepted: 1, declined: 1, missed: 1 });
    expect(p.offers.acceptance_rate).toBeCloseTo(1 / 3);
    expect(p.online.online_7d_s).toBe(3 * 3600);
    expect(p.online.shifts_30d).toBe(1);
    expect(p.trips[0]).toMatchObject({ id: TRIP, status: 'completed', stars: 4, rider_name: 'Rose Peoplerider' });
    expect(p.stats.cancellation_rate).toBe(0);
    expect(p.notes.map((n: any) => n.note)).toEqual(['A appelé pour son assurance.']);
    expect(p.status_history.map((e: any) => e.kind)).toEqual(['status', 'signed_up']);
    expect(p.status_history[0]).toMatchObject({ detail: { from: 'approved', to: 'suspended' }, note: 'Plainte client' });
    expect(p.audit.map((e: any) => e.kind)).toEqual(['note', 'status']);
    expect(p.earnings).toEqual([]);
    expect(p.transfers).toEqual([]);
    expect(p.documents).toHaveLength(2);
    await call('POST', `/v1/admin/drivers/${DRIVER}/status`, h.admin, { status: 'approved' });
  });

  it('disables an account: sessions end, the driver goes offline, sign-in is refused; enabling undoes it', async () => {
    const driver = await signIn({ phone: PHONE.driver }, 'rider');
    expect((await call('POST', `/v1/admin/users/${U.driver}/disable`, h.reviewer, { reason: 'test' })).json().error).toBe('admin_only');
    expect((await call('POST', `/v1/admin/users/${U.driver}/disable`, h.admin, {})).statusCode).toBe(400); // reason required
    const r = await call('POST', `/v1/admin/users/${U.driver}/disable`, h.admin, { reason: 'Plainte de sécurité' });
    expect(r.statusCode).toBe(200);
    expect(r.json().disabled_at).toBeTruthy();
    expect((await db.query(`SELECT active_mode FROM drivers WHERE id = $1`, [DRIVER])).rows[0].active_mode).toBe('offline');
    expect((await app.inject({ method: 'POST', url: '/v1/auth/refresh', payload: { refresh_token: driver.refresh } })).statusCode).toBe(401);
    const start = (await app.inject({ method: 'POST', url: '/v1/auth/otp/start', payload: { phone: PHONE.driver, role: 'rider' } })).json();
    if (start.challenge_id) {
      const v = await app.inject({ method: 'POST', url: '/v1/auth/otp/verify', payload: { challenge_id: start.challenge_id, code: start.dev_code } });
      expect(v.json().error).toBe('account_disabled');
    }
    expect((await call('POST', `/v1/admin/users/${U.admin}/disable`, h.admin, { reason: 'myself' })).json().error).toBe('cannot_disable_self');

    const e = await call('POST', `/v1/admin/users/${U.driver}/enable`, h.admin, {});
    expect(e.json().disabled_at).toBeNull();
  });

  it('lets admins correct the profile and car before or after approval, logging each change', async () => {
    const path = `/v1/admin/drivers/${DRIVER}/profile`;
    // Reviewers (and finance / dispatch) look but don't change profiles.
    expect((await call('PATCH', path, h.reviewer, { full_name: 'X' })).json().error).toBe('admin_only');
    expect((await call('PATCH', path, h.admin, { gst_hst_number: 'nope' })).json()).toMatchObject({ error: 'invalid_profile', detail: 'gst_hst_number' });
    expect((await call('PATCH', path, h.admin, { home_jurisdiction: 'XX-NOWHERE' })).json().error).toBe('unknown_area');
    expect((await call('PATCH', path, h.admin, { vehicle_type: 'bicycle', taxi_approved: true })).json().error).toBe('taxi_not_possible');

    const res = await call('PATCH', path, h.admin, {
      full_name: 'Dina Corrected', locale: 'en-CA', home_jurisdiction: 'CA-QC', taxi_approved: true, conditions_checked: true, in_register: true,
      licence_file_number: 'K1234-56789', gst_hst_number: '123456789 RT 0001', qst_number: '1234567890TQ0001', reason: 'Called the driver',
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().changed).toEqual(expect.arrayContaining(['full_name', 'locale', 'home_jurisdiction', 'taxi_approved', 'gst_hst_number']));
    let p = (await call('GET', `/v1/admin/drivers/${DRIVER}`)).json();
    expect(p.can_edit).toBe(true);
    expect(p.areas.map((a: any) => a.code)).toContain('CA-QC');
    expect(p.driver).toMatchObject({ full_name: 'Dina Corrected', locale: 'en-CA', home_jurisdiction: 'CA-QC', taxi_approved: true,
      licence_file_number: 'K1234-56789', gst_hst_number: '123456789RT0001', qst_number: '1234567890TQ0001' });
    expect(p.driver.conditions_verified_at).toBeTruthy();
    const ev = p.audit.find((e: any) => e.kind === 'profile_updated');
    expect(ev).toMatchObject({ note: 'Called the driver', detail: { changes: { full_name: { from: 'Dina Peopledriver', to: 'Dina Corrected' } } } });
    expect((await call('PATCH', path, h.admin, { full_name: 'Dina Corrected' })).json()).toMatchObject({ unchanged: true });

    // A bike takes taxi away, and the driver out of taxi mode; cleared numbers are removed.
    await db.query(`UPDATE drivers SET status = 'approved', active_mode = 'both' WHERE id = $1`, [DRIVER]);
    await call('PATCH', path, h.admin, { vehicle_type: 'ebike_scooter', gst_hst_number: '', in_register: false, conditions_checked: false });
    const d = (await db.query(`SELECT taxi_approved, active_mode, gst_hst_number, struck_off_at, conditions_verified_at FROM drivers WHERE id = $1`, [DRIVER])).rows[0];
    expect(d).toMatchObject({ taxi_approved: false, active_mode: 'parcel', gst_hst_number: null, conditions_verified_at: null });
    expect(d.struck_off_at).toBeTruthy();
    await call('PATCH', path, h.admin, { vehicle_type: 'car', in_register: true });
    expect((await db.query(`SELECT struck_off_at FROM drivers WHERE id = $1`, [DRIVER])).rows[0].struck_off_at).toBeNull();

    // The car: added by staff when none was declared, then corrected.
    const car = { make: 'Toyota', model: 'Camry', model_year: 2022, plate: 'abc 123', colour: 'Grey', vin: VIN, owner_name: 'Dina Corrected', engine_type: 'hybrid' };
    expect((await call('PUT', `/v1/admin/drivers/${DRIVER}/vehicle`, h.reviewer, car)).json().error).toBe('admin_only');
    expect((await call('PUT', `/v1/admin/drivers/${DRIVER}/vehicle`, h.admin, { ...car, vin: 'short' })).json()).toMatchObject({ error: 'invalid_vehicle', detail: 'vin' });
    expect((await call('PUT', `/v1/admin/drivers/${DRIVER}/vehicle`, h.admin, car)).json().vehicle).toMatchObject({ plate: 'ABC 123', colour: 'Grey', status: 'pending' });
    expect((await call('PUT', `/v1/admin/drivers/${DRIVER}/vehicle`, h.admin, { ...car, colour: 'Black', model_year: 2023 })).json().vehicle).toMatchObject({ colour: 'Black', model_year: 2023 });
    p = (await call('GET', `/v1/admin/drivers/${DRIVER}`)).json();
    expect(p.vehicle).toMatchObject({ make: 'Toyota', colour: 'Black', model_year: 2023 });
    const carEvents = p.audit.filter((e: any) => e.kind === 'vehicle_updated');
    expect(carEvents).toHaveLength(2);
    expect(carEvents[0].detail.changes).toEqual({ model_year: { from: 2022, to: 2023 }, colour: { from: 'Grey', to: 'Black' } });
  });

  it('gives each driver an ID (fleet number) staff can change, refusing one already taken', async () => {
    const mine = (await db.query(`SELECT fleet_number FROM drivers WHERE id = $1`, [DRIVER])).rows[0].fleet_number;
    expect(Number.isInteger(mine)).toBe(true);
    const taken = (await db.query(`SELECT fleet_number FROM drivers WHERE id <> $1 AND deleted_at IS NULL AND fleet_number IS NOT NULL LIMIT 1`, [DRIVER])).rows[0];
    const path = `/v1/admin/drivers/${DRIVER}/profile`;
    // A free number well above the ones handed out, like a dome already painted.
    const free = (await db.query(`SELECT coalesce(max(fleet_number), 0) + 500 AS n FROM drivers`)).rows[0].n;
    expect((await call('PATCH', path, h.admin, { fleet_number: free })).json().changed).toEqual(['fleet_number']);
    let p = (await call('GET', `/v1/admin/drivers/${DRIVER}`)).json();
    expect(p.driver.fleet_number).toBe(free);
    expect(p.audit.find((e: any) => e.kind === 'profile_updated').detail.changes.fleet_number).toEqual({ from: mine, to: free });
    expect((await call('GET', '/v1/admin/drivers')).json().find((d: any) => d.id === DRIVER).fleet_number).toBe(free);
    // Trip search by "#NNN" finds this driver's trip.
    expect((await call('GET', `/v1/admin/trips?q=%23${free}`)).json().trips.map((t: any) => t.id)).toContain(TRIP);
    expect((await call('GET', `/v1/admin/trips?q=%23${free}`)).json().trips[0].driver_number).toBe(free);
    if (taken) {
      expect((await call('PATCH', path, h.admin, { fleet_number: taken.fleet_number })).json()).toMatchObject({ error: 'fleet_number_taken' });
    }
    // The number goes back to being free when it changes; a new driver takes the lowest free number.
    await call('PATCH', path, h.admin, { fleet_number: mine });
    p = (await call('GET', `/v1/admin/drivers/${DRIVER}`)).json();
    expect(p.driver.fleet_number).toBe(mine);
  });

  it('only super admins manage staff; a new person gets a temporary password, shown once', async () => {
    const list = (await call('GET', '/v1/admin/staff', h.reviewer)).json();
    expect(list.map((s: any) => s.email)).toEqual(expect.arrayContaining([EMAIL.admin, EMAIL.reviewer]));
    expect(list.find((s: any) => s.email === EMAIL.admin)).toMatchObject({ staff_role: 'super_admin', has_password: true, locked: false });
    expect((await call('POST', '/v1/admin/staff', h.reviewer, { username: 'nina.new' })).json().error).toBe('super_admin_only');
    expect((await call('POST', '/v1/admin/staff', h.admin, { username: 'no' })).json().error).toBe('invalid_username');

    const add = (await call('POST', '/v1/admin/staff', h.admin, { username: 'Nina.New', email: 'People-New@Transpo.test', full_name: 'Nina New', staff_role: 'reviewer' })).json();
    expect(add).toMatchObject({ username: 'nina.new', email: EMAIL.added, staff_role: 'reviewer', created: true });
    expect((await call('POST', '/v1/admin/staff', h.admin, { username: 'nina.new' })).json().error).toBe('username_taken');
    expect((await call('POST', '/v1/admin/staff', h.admin, { username: 'nina2', email: EMAIL.added })).json().error).toBe('already_staff');
    expect(add.temporary_password).toMatch(/^[A-HJ-NP-Za-km-np-z2-9]{4}(-[A-HJ-NP-Za-km-np-z2-9]{4}){3}$/);
    const row = (await db.query(`SELECT password_hash, must_change_password FROM staff_members WHERE user_id = $1`, [add.user_id])).rows[0];
    expect(row.password_hash).toMatch(/^scrypt\$32768\$8\$3\$/);
    expect(row.password_hash).not.toContain(add.temporary_password);
    expect(row.must_change_password).toBe(true);
    // No code for staff, ever.
    expect((await app.inject({ method: 'POST', url: '/v1/auth/otp/start', payload: { email: EMAIL.added, role: 'admin' } })).json().error).toBe('use_password');

    // First sign-in with the temporary password: only "choose your password" is open.
    const login = (pw: string, who = 'NINA.new') => app.inject({ method: 'POST', url: '/v1/auth/staff/login', payload: { login: who, password: pw } });
    const first = await login(add.temporary_password);
    expect(first.json()).toMatchObject({ role: 'admin', must_change_password: true, user: { staff_role: 'reviewer', must_change_password: true, full_name: 'Nina New' } });
    const temp = { authorization: `Bearer ${first.json().access_token}` };
    expect((await call('GET', '/v1/admin/tariffs', temp)).json().error).toBe('password_change_required');
    expect((await call('GET', '/v1/me', temp)).statusCode).toBe(200);
    const change = (current: string, next: string) => app.inject({ method: 'POST', url: '/v1/auth/staff/password', headers: temp, payload: { current_password: current, new_password: next } });
    expect((await change(add.temporary_password, 'short')).json().error).toBe('password_too_short');
    expect((await change(add.temporary_password, 'aaaaaaaaaaaaaaaa')).json().error).toBe('password_too_simple');
    expect((await change('not-the-password', 'Gatineau river 2027!')).json().error).toBe('wrong_password');
    const changed = await change(add.temporary_password, 'Gatineau river 2027!');
    expect(changed.json()).toMatchObject({ user: { must_change_password: false } });
    expect((await call('GET', '/v1/admin/tariffs', { authorization: `Bearer ${changed.json().access_token}` })).statusCode).toBe(200);
    expect((await call('GET', '/v1/me', temp)).statusCode).toBe(401); // the temporary session ended
    expect((await login(add.temporary_password)).json().error).toBe('invalid_credentials');
    expect((await login('Gatineau river 2027!')).json().must_change_password).toBe(false);
    expect((await login('Gatineau river 2027!', EMAIL.added)).statusCode).toBe(200); // email works too

    // Only a super admin resets a password. Your own: change it yourself.
    expect((await call('POST', `/v1/admin/staff/${add.user_id}/password`, h.reviewer, {})).json().error).toBe('super_admin_only');
    expect((await call('POST', `/v1/admin/staff/${U.admin}/password`, h.admin, {})).json().error).toBe('use_change_password');
    expect((await call('POST', `/v1/admin/staff/${add.user_id}/password`, h.admin, { password: 'tiny' })).json().error).toBe('password_too_short');
    const typed = await call('POST', `/v1/admin/staff/${add.user_id}/password`, h.admin, { password: 'Typed by Georges 99' });
    expect(typed.json()).toEqual({ user_id: add.user_id }); // typed: nothing to show
    expect((await login('Gatineau river 2027!')).json().error).toBe('invalid_credentials');
    expect((await login('Typed by Georges 99')).json().must_change_password).toBe(true);

    // Promoting the reviewer ends their portal session; an existing member keeps their password.
    const promote = (await call('PATCH', `/v1/admin/staff/${U.reviewer}`, h.admin, { staff_role: 'admin' })).json();
    expect(promote).toMatchObject({ staff_role: 'admin', email: EMAIL.reviewer });
    expect((await app.inject({ method: 'POST', url: '/v1/auth/refresh', payload: { refresh_token: h.reviewer.refresh } })).statusCode).toBe(401);
    // A plain admin changes accounts but not staff.
    const plainAdmin = await signIn({ email: EMAIL.reviewer }, 'admin');
    expect((await call('PATCH', `/v1/admin/staff/${add.user_id}`, plainAdmin, { staff_role: 'admin' })).json().error).toBe('super_admin_only');

    expect((await call('PATCH', `/v1/admin/staff/${U.admin}`, h.admin, { staff_role: 'admin' })).json().error).toBe('cannot_demote_self');
    expect((await call('DELETE', `/v1/admin/staff/${U.admin}`, h.admin)).json().error).toBe('cannot_remove_self');
    expect((await call('DELETE', `/v1/admin/staff/${add.user_id}`, plainAdmin)).json().error).toBe('super_admin_only');
    expect((await call('DELETE', `/v1/admin/staff/${add.user_id}`, h.admin)).json()).toEqual({ ok: true });
    expect((await call('DELETE', `/v1/admin/staff/${add.user_id}`, h.admin)).statusCode).toBe(404);
    expect((await login('Typed by Georges 99')).json().error).toBe('invalid_credentials');
  }, 20_000); // password hashing is slow on purpose

  it('locks a staff account after 5 wrong passwords until a super admin resets it, and limits each address', async () => {
    const add = (await call('POST', '/v1/admin/staff', h.admin, { username: 'lock.test', email: EMAIL.added, staff_role: 'reviewer' })).json();
    const login = (password: string, ip = '10.9.8.7') =>
      app.inject({ method: 'POST', url: '/v1/auth/staff/login', payload: { login: 'lock.test', password }, remoteAddress: ip });
    await db.query(`DELETE FROM staff_login_attempts WHERE ip IN ('10.9.8.7', '10.9.8.8')`);
    for (let i = 0; i < 4; i++) expect((await login('wrong password!!')).json().error).toBe('invalid_credentials');
    const fifth = await login('wrong password!!');
    expect(fifth.statusCode).toBe(423);
    expect(fifth.json()).toMatchObject({ error: 'account_locked', retry_after: 900 });
    expect((await login(add.temporary_password)).json().error).toBe('account_locked'); // even the right one
    expect((await call('GET', '/v1/admin/staff', h.admin)).json().find((s: any) => s.user_id === add.user_id).locked).toBe(true);

    const reset = (await call('POST', `/v1/admin/staff/${add.user_id}/password`, h.admin, {})).json();
    expect((await login(reset.temporary_password)).statusCode).toBe(200);

    // An unknown email answers like a wrong password, and creates nothing.
    const ghost = await app.inject({ method: 'POST', url: '/v1/auth/staff/login', payload: { email: 'ghost@transpo.test', password: 'whatever-whatever' }, remoteAddress: '10.9.8.8' });
    expect(ghost.json().error).toBe('invalid_credentials');
    expect((await db.query(`SELECT 1 FROM users WHERE email = 'ghost@transpo.test'`)).rowCount).toBe(0);
    // 20 failures from one address in 15 minutes: that address waits.
    await db.query(`INSERT INTO staff_login_attempts (email, ip, ok) SELECT 'x@transpo.test', '10.9.8.8', false FROM generate_series(1, 19)`);
    expect((await app.inject({ method: 'POST', url: '/v1/auth/staff/login', payload: { login: 'lock.test', password: reset.temporary_password }, remoteAddress: '10.9.8.8' })).statusCode).toBe(429);
    await db.query(`DELETE FROM staff_login_attempts WHERE ip IN ('10.9.8.7', '10.9.8.8')`);
  }, 20_000); // password hashing is slow on purpose

  it('finance and dispatch staff only reach their part of the portal', async () => {
    const make = async (username: string, staff_role: string) => {
      const r = (await call('POST', '/v1/admin/staff', h.admin, { username, staff_role, password: 'Temporary pass 2026' })).json();
      const first = (await app.inject({ method: 'POST', url: '/v1/auth/staff/login', payload: { login: username, password: 'Temporary pass 2026' } })).json();
      const changed = (await app.inject({ method: 'POST', url: '/v1/auth/staff/password', headers: { authorization: `Bearer ${first.access_token}` },
        payload: { current_password: 'Temporary pass 2026', new_password: 'Our own long pass 77' } })).json();
      return { id: r.user_id as string, h: { authorization: `Bearer ${changed.access_token}` } };
    };
    const fin = await make('compta.test', 'finance');
    const disp = await make('repart.test', 'dispatcher');
    const status = async (who: Record<string, string>, method: 'GET' | 'POST', path: string, payload?: object) => (await call(method, path, who, payload)).statusCode;
    try {
      // Accountant: money yes; driver documents, dispatch, settings and accounts no.
      expect(await status(fin.h, 'GET', '/v1/admin/reports/payouts?from=2026-12-01&to=2026-12-08')).toBe(200);
      expect(await status(fin.h, 'GET', '/v1/admin/trips')).toBe(200);
      expect(await status(fin.h, 'GET', '/v1/admin/live')).toBe(403);
      expect(await status(fin.h, 'POST', `/v1/admin/trips/${TRIP}/redispatch`, {})).toBe(403);
      expect(await status(fin.h, 'POST', `/v1/admin/users/${U.rider}/disable`, { reason: 'test reason' })).toBe(403);
      // Dispatcher: trips and the live map yes; money reports no.
      expect(await status(disp.h, 'GET', '/v1/admin/live')).toBe(200);
      expect(await status(disp.h, 'GET', '/v1/admin/trips')).toBe(200);
      expect(await status(disp.h, 'GET', '/v1/admin/reports/payouts?from=2026-12-01&to=2026-12-08')).toBe(403);
      expect((await call('GET', `/v1/admin/trips/${TRIP}/payments`, disp.h)).json().error).toBe('role_not_allowed');
      expect(await status(disp.h, 'POST', `/v1/admin/trips/${TRIP}/refunds`, { amount_cents: 100, reason: 'x' })).toBe(403);
      // Driver page: the accountant sees money but no documents; the dispatcher neither. Both may leave notes.
      const finView = (await call('GET', `/v1/admin/drivers/${DRIVER}`, fin.h)).json();
      expect(finView.documents).toBeNull();
      expect(finView.payouts).not.toBeNull();
      const dispView = (await call('GET', `/v1/admin/drivers/${DRIVER}`, disp.h)).json();
      expect(dispView).toMatchObject({ documents: null, payouts: null, earnings: null, transfers: null, payout_account: null });
      expect(dispView.rating.count).toBe(1);
      expect(await status(fin.h, 'POST', `/v1/admin/drivers/${DRIVER}/notes`, { note: 'Relevé envoyé.' })).toBe(201);
      expect(await status(disp.h, 'POST', `/v1/admin/drivers/${DRIVER}/notes`, { note: 'Joint par téléphone.' })).toBe(201);
    } finally {
      for (const x of [fin, disp]) await call('DELETE', `/v1/admin/staff/${x.id}`, h.admin);
      await db.query(`DELETE FROM auth_sessions WHERE user_id = ANY($1)`, [[fin.id, disp.id]]);
      await db.query(`DELETE FROM users WHERE id = ANY($1)`, [[fin.id, disp.id]]);
    }
  });
});
