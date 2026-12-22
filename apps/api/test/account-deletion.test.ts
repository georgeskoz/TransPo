// Account deletion end to end (9d-series ids, phones +1819555070x). Needs DATABASE_URL (migrated + seeded).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, createPool, type RouteProvider } from '../src/app';
import { FakeGateway } from '../src/payments/fake-gateway';
import { purgeExpiredAccounts, retainUntil, retryPendingExternal } from '../src/account-deletion';
import type { ObjectStore } from '../src/storage';
import { staffLogin } from './staff-login';

const url = process.env.DATABASE_URL;
const fixedRoute: RouteProvider = { async route() { return { distance_m: 5_000, duration_s: 600 }; } };

const U = {
  rider: '9d000000-0000-0000-0000-0000000000a1',
  driver: '9d000000-0000-0000-0000-0000000000a2',
  staff: '9d000000-0000-0000-0000-0000000000a3',
  other: '9d000000-0000-0000-0000-0000000000a4',
};
const DRIVER = '9d100000-0000-0000-0000-000000000001';
const TRIP = { done: '9d200000-0000-0000-0000-000000000001', active: '9d200000-0000-0000-0000-000000000002', driven: '9d200000-0000-0000-0000-000000000003' };
const PHONE = { rider: '+18195550701', driver: '+18195550702', other: '+18195550704' };
const STAFF_EMAIL = 'deletion-staff@transpo.test';
const ALL_USERS = Object.values(U);

class MemoryStore implements ObjectStore {
  deleted: string[] = [];
  failOnce = new Set<string>();
  async signUpload() { return { url: '', method: 'PUT' as const, headers: {}, expires_at: '' }; }
  async signDownload() { return { url: '', expires_at: '' }; }
  async put() {}
  async head() { return null; }
  async delete(key: string) {
    if (this.failOnce.delete(key)) throw new Error('bucket down');
    this.deleted.push(key);
  }
}

describe.skipIf(!url)('account deletion (PostGIS)', () => {
  const db = createPool(url);
  const gateway = new FakeGateway();
  const store = new MemoryStore();
  const app = buildApp({
    db, routes: fixedRoute, store, push: null,
    auth: { secret: 'test-secret-test-secret-test-secret-1234', sender: { async send() {} }, exposeCodes: true },
    payments: {
      gateway, taxRemitter: 'driver', driverReturnUrl: 'x://p', driverRefreshUrl: 'x://p',
      platform: { name: 'TransPo Inc.', gst_hst_number: null, qst_number: null },
    },
  });
  let ids: { jurisdiction: string; tariff: string; tax: string };

  async function signIn(who: { phone?: string; email?: string }, role: 'rider' | 'driver' | 'admin') {
    if (role === 'admin') {
      const res = await staffLogin(app, db, who.email!);
      expect(res.statusCode).toBe(200);
      return { authorization: `Bearer ${res.json().access_token}` };
    }
    const { challenge_id, dev_code } = (await app.inject({ method: 'POST', url: '/v1/auth/otp/start', payload: { ...who, role } })).json();
    const res = await app.inject({ method: 'POST', url: '/v1/auth/otp/verify', payload: { challenge_id, code: dev_code } });
    expect(res.statusCode).toBe(200);
    return { authorization: `Bearer ${res.json().access_token}` };
  }
  const code = async (headers: Record<string, string>) => (await app.inject({ method: 'POST', url: '/v1/me/deletion/code', payload: {}, headers })).json();
  const del = (headers: Record<string, string>, c: { challenge_id: string; dev_code?: string; code?: string }) =>
    app.inject({ method: 'POST', url: '/v1/me/delete', payload: { challenge_id: c.challenge_id, code: c.code ?? c.dev_code }, headers });

  async function trip(id: string, customer: string, driver: string | null, status: string, extra = '') {
    await db.query(
      `INSERT INTO trips (id, service_type, customer_id, driver_id, jurisdiction_id, tariff_id, tax_profile_id, pickup_point, dropoff_point,
                          pickup_address, dropoff_address, status, total_cents ${extra ? ', completed_at' : ''})
       VALUES ($1, 'parcel', $2, $3, $4, $5, $6, 'SRID=4326;POINT(-75.70 45.42)', 'SRID=4326;POINT(-75.69 45.43)',
               '1 Home St', '2 Work Ave', $7, 1500 ${extra ? `, ${extra}` : ''})`,
      [id, customer, driver, ids.jurisdiction, ids.tariff, ids.tax, status]);
  }

  async function cleanup() {
    const trips = Object.values(TRIP);
    await db.query(`DELETE FROM driver_transfers WHERE trip_id = ANY($1) OR driver_id = $2`, [trips, DRIVER]);
    await db.query(`DELETE FROM payments WHERE trip_id = ANY($1)`, [trips]);
    await db.query(`DELETE FROM receipts WHERE trip_id = ANY($1)`, [trips]);
    await db.query(`DELETE FROM trips WHERE id = ANY($1)`, [trips]);
    await db.query(`DELETE FROM drivers WHERE id = $1`, [DRIVER]);
    await db.query(`DELETE FROM account_deletions WHERE user_id = ANY($1)`, [ALL_USERS]);
    await db.query(`DELETE FROM users WHERE id = ANY($1)`, [ALL_USERS]);
    await db.query(`DELETE FROM otp_challenges WHERE destination = ANY($1)`, [[...Object.values(PHONE), STAFF_EMAIL]]);
  }

  beforeAll(async () => {
    const j = (await db.query(`SELECT id FROM jurisdictions WHERE code = 'CA-ON-OTTAWA'`)).rows[0].id;
    const tariff = (await db.query(`SELECT id FROM tariff_profiles LIMIT 1`)).rows[0].id;
    const tax = (await db.query(`SELECT id FROM tax_profiles LIMIT 1`)).rows[0].id;
    ids = { jurisdiction: j, tariff, tax };
    await cleanup();
    await db.query(
      `INSERT INTO users (id, phone_e164, email, full_name) VALUES
        ($1, $5, NULL, 'Rita Rider'), ($2, $6, NULL, 'Dan Driver'), ($3, NULL, $8, 'Sam Staff'), ($4, $7, NULL, 'Olga Other')`,
      [U.rider, U.driver, U.staff, U.other, PHONE.rider, PHONE.driver, PHONE.other, STAFF_EMAIL]);
    await db.query(`INSERT INTO staff_members (user_id) VALUES ($1)`, [U.staff]);
    await db.query(
      `INSERT INTO drivers (id, user_id, driver_class, status, gst_hst_number) VALUES ($1, $2, 'delivery_only', 'approved', '123456789RT0001')`,
      [DRIVER, U.driver]);
    await db.query(
      `INSERT INTO driver_permits (driver_id, jurisdiction_id, permit_type, document_data, storage_key, verified_status)
       VALUES ($1, $2, 'licence', '{"licence_number": "L1234"}', 'permits/dan/licence.jpg', 'verified')`, [DRIVER, j]);
    await db.query(`INSERT INTO driver_payout_accounts (driver_id, stripe_account_id) VALUES ($1, 'acct_fake_dan')`, [DRIVER]);
    await db.query(`INSERT INTO payment_customers (user_id, stripe_customer_id) VALUES ($1, 'cus_fake_rita')`, [U.rider]);
    gateway.addCard('cus_fake_rita');
  });
  afterAll(async () => {
    await cleanup();
    await app.close();
    await db.end();
  });

  it('needs a signed-in account', async () => {
    expect((await app.inject({ url: '/v1/me/deletion' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/v1/me/delete', payload: {} })).statusCode).toBe(401);
  });

  it('keeps 6 full tax years: purge date is Jan 1 seven years after the deletion year', () => {
    expect(retainUntil(new Date('2026-12-09T12:00:00Z'))).toBe('2033-01-01');
    // 03:00 UTC on Jan 1 is still Dec 31 in Toronto.
    expect(retainUntil(new Date('2027-01-01T03:00:00Z'))).toBe('2033-01-01');
  });

  it('blocks a rider with a trip in progress, then deletes once it is over', async () => {
    const rider = await signIn({ phone: PHONE.rider }, 'rider');
    await trip(TRIP.done, U.rider, DRIVER, 'completed', 'now()');
    await db.query(`INSERT INTO parcels (trip_id, size, weight_kg, recipient_name, recipient_phone, pickup_instructions, tracking_token_hash, pod_method, pod_storage_key)
                    VALUES ($1, 'small', 1, 'Rob Recipient', '+18195559999', 'Side door', 'hash-rita', 'photo', 'pod/rita.jpg')`, [TRIP.done]);
    await db.query(`INSERT INTO trip_locations (trip_id, driver_id, point, recorded_at) VALUES ($1, $2, 'SRID=4326;POINT(-75.7 45.42)', now())`, [TRIP.done, DRIVER]);
    await db.query(`INSERT INTO payments (trip_id, kind, status, authorized_cents, captured_cents) VALUES ($1, 'fare', 'captured', 1500, 1500)`, [TRIP.done]);
    await db.query(`INSERT INTO receipts (trip_id, payload) VALUES ($1, '{"total_cents": 1500}')`, [TRIP.done]);
    await trip(TRIP.active, U.rider, null, 'requested');

    const pre = (await app.inject({ url: '/v1/me/deletion', headers: rider })).json();
    expect(pre).toMatchObject({ can_delete: false, blockers: [{ code: 'active_trip', trip_ids: [TRIP.active] }], confirm_by: { channel: 'sms', destination: '•••0701' }, retention_years: 6 });

    const c = await code(rider);
    expect(c).toMatchObject({ channel: 'sms', destination: '•••0701' });
    const blocked = await del(rider, c);
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json().blockers[0].code).toBe('active_trip');

    // The trip ends; its card hold is still open -> blocked until it settles.
    await db.query(`UPDATE trips SET status = 'cancelled' WHERE id = $1`, [TRIP.active]);
    await db.query(`INSERT INTO payments (trip_id, kind, status, authorized_cents) VALUES ($1, 'fare', 'authorized', 1500)`, [TRIP.active]);
    expect((await del(rider, c)).json().blockers).toEqual([{ code: 'unsettled_payment', trip_ids: [TRIP.active] }]);
    await db.query(`UPDATE payments SET status = 'cancelled' WHERE trip_id = $1`, [TRIP.active]);

    // Wrong code, and a code sent to someone else, are refused. The earlier code is still good.
    expect((await del(rider, { challenge_id: c.challenge_id, code: c.dev_code === '000000' ? '111111' : '000000' })).json().error).toBe('wrong_code');
    const otherCode = (await app.inject({ method: 'POST', url: '/v1/auth/otp/start', payload: { phone: PHONE.other, role: 'rider' } })).json();
    // A sign-in code is never a confirmation code (it looks expired), whoever it went to.
    expect((await del(rider, otherCode)).json().error).toBe('code_expired');

    const ok = await del(rider, c);
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ user_id: U.rider, driver_id: null });

    // Identity gone, sessions gone (the old access token stops working at once), cards deleted at Stripe.
    const u = (await db.query(`SELECT phone_e164, email, full_name, deleted_at, disabled_at FROM users WHERE id = $1`, [U.rider])).rows[0];
    expect(u).toMatchObject({ phone_e164: null, email: null, full_name: null });
    expect(u.deleted_at).not.toBeNull();
    expect((await db.query(`SELECT 1 FROM auth_sessions WHERE user_id = $1`, [U.rider])).rowCount).toBe(0);
    expect((await app.inject({ url: '/v1/me', headers: rider })).statusCode).toBe(401);
    expect(gateway.deletedCustomers.has('cus_fake_rita')).toBe(true);
    expect((await db.query(`SELECT 1 FROM payment_customers WHERE user_id = $1`, [U.rider])).rowCount).toBe(0);

    // Recipient details, delivery photo and GPS trail removed; trip, payment and receipt kept for tax.
    const parcel = (await db.query(`SELECT recipient_name, recipient_phone, pickup_instructions, tracking_token_hash, pod_method, pod_storage_key, pod_erased_at
                                      FROM parcels WHERE trip_id = $1`, [TRIP.done])).rows[0];
    expect(parcel).toMatchObject({ recipient_name: null, recipient_phone: null, pickup_instructions: null, tracking_token_hash: null, pod_method: 'photo', pod_storage_key: null });
    expect(parcel.pod_erased_at).not.toBeNull();
    expect(store.deleted).toContain('pod/rita.jpg');
    expect((await db.query(`SELECT 1 FROM trip_locations WHERE trip_id = $1`, [TRIP.done])).rowCount).toBe(0);
    expect((await db.query(`SELECT total_cents, customer_id FROM trips WHERE id = $1`, [TRIP.done])).rows[0]).toEqual({ total_cents: 1500, customer_id: U.rider });
    expect((await db.query(`SELECT 1 FROM receipts WHERE trip_id = $1`, [TRIP.done])).rowCount).toBe(1);
    expect((await db.query(`SELECT requested_via, retain_until::text FROM account_deletions WHERE user_id = $1`, [U.rider])).rows[0])
      .toMatchObject({ requested_via: 'rider_app' });

    // The same phone can sign up again: it becomes a new, empty account.
    await db.query(`DELETE FROM otp_challenges WHERE destination = $1`, [PHONE.rider]);
    await signIn({ phone: PHONE.rider }, 'rider');
    const fresh = (await db.query(`SELECT id FROM users WHERE phone_e164 = $1`, [PHONE.rider])).rows[0];
    expect(fresh.id).not.toBe(U.rider);
    await db.query(`DELETE FROM users WHERE id = $1`, [fresh.id]);
  });

  it('blocks a driver who is still owed money; staff can override and pay by hand', async () => {
    const driver = await signIn({ phone: PHONE.driver }, 'driver');
    await trip(TRIP.driven, U.other, DRIVER, 'completed', 'now()');
    const pay = (await db.query(`INSERT INTO payments (trip_id, kind, status, authorized_cents, captured_cents) VALUES ($1, 'fare', 'captured', 2000, 2000) RETURNING id`, [TRIP.driven])).rows[0].id;
    await db.query(`INSERT INTO driver_transfers (payment_id, trip_id, driver_id, amount_cents, status) VALUES ($1, $2, $3, 1600, 'held')`, [pay, TRIP.driven, DRIVER]);

    const pre = (await app.inject({ url: '/v1/me/deletion', headers: driver })).json();
    expect(pre.blockers).toEqual([{ code: 'unpaid_payouts', amount_cents: 1600, transfers: 1 }]);
    const c = await code(driver);
    expect((await del(driver, c)).statusCode).toBe(409);

    // Staff (reviewer role can't, admin can) delete with the override; the file store fails once and is retried later.
    const admin = await signIn({ email: STAFF_EMAIL }, 'admin');
    expect((await app.inject({ method: 'POST', url: `/v1/admin/users/${U.driver}/delete`, payload: {}, headers: admin })).json().blockers[0].code).toBe('unpaid_payouts');
    store.failOnce.add('permits/dan/licence.jpg');
    const res = await app.inject({ method: 'POST', url: `/v1/admin/users/${U.driver}/delete`, payload: { ignore_unpaid_payouts: true }, headers: admin });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ user_id: U.driver, driver_id: DRIVER });

    const d = (await db.query(`SELECT status, active_mode, gst_hst_number, deleted_at FROM drivers WHERE id = $1`, [DRIVER])).rows[0];
    expect(d).toMatchObject({ status: 'suspended', active_mode: 'offline', gst_hst_number: null });
    expect((await db.query(`SELECT document_data, storage_key, permit_type FROM driver_permits WHERE driver_id = $1`, [DRIVER])).rows[0])
      .toEqual({ document_data: {}, storage_key: null, permit_type: 'licence' });
    expect((await db.query(`SELECT 1 FROM driver_payout_accounts WHERE driver_id = $1`, [DRIVER])).rowCount).toBe(0);
    expect((await app.inject({ url: '/v1/me', headers: driver })).statusCode).toBe(401);
    // The transfer record stays (money owed is settled by hand), as does the other rider's trip.
    expect((await db.query(`SELECT 1 FROM driver_transfers WHERE driver_id = $1`, [DRIVER])).rowCount).toBe(1);

    const row = (await db.query(`SELECT requested_via, processed_by, pending_external FROM account_deletions WHERE user_id = $1`, [U.driver])).rows[0];
    expect(row).toMatchObject({ requested_via: 'staff', processed_by: U.staff, pending_external: [{ kind: 'object', id: 'permits/dan/licence.jpg' }] });
    await retryPendingExternal({ db, store, gateway: () => gateway });
    expect(store.deleted).toContain('permits/dan/licence.jpg');
    expect((await db.query(`SELECT pending_external FROM account_deletions WHERE user_id = $1`, [U.driver])).rows[0].pending_external).toEqual([]);

    // Deleting twice is refused.
    expect((await app.inject({ method: 'POST', url: `/v1/admin/users/${U.driver}/delete`, payload: {}, headers: admin })).json().error).toBe('already_deleted');
  });

  it('a staff member must lose staff access before deleting their own account', async () => {
    const admin = await signIn({ email: STAFF_EMAIL }, 'admin');
    expect((await app.inject({ url: '/v1/me/deletion', headers: admin })).json()).toMatchObject({ can_delete: false, blockers: [{ code: 'staff_account' }] });
  });

  it('purges kept records only after the retention date', async () => {
    expect((await purgeExpiredAccounts(db, new Date('2030-06-01T00:00:00Z'))).purged).toBe(0);
    expect((await db.query(`SELECT 1 FROM trips WHERE id = $1`, [TRIP.done])).rowCount).toBe(1);

    const later = new Date(`${retainUntil(new Date())}T12:00:00Z`);
    const r = await purgeExpiredAccounts(db, later);
    expect(r.purged).toBeGreaterThanOrEqual(2);
    for (const t of Object.values(TRIP)) expect((await db.query(`SELECT 1 FROM trips WHERE id = $1`, [t])).rowCount).toBe(0);
    expect((await db.query(`SELECT 1 FROM receipts WHERE trip_id = $1`, [TRIP.done])).rowCount).toBe(0);
    expect((await db.query(`SELECT 1 FROM users WHERE id = ANY($1)`, [[U.rider, U.driver]])).rowCount).toBe(0);
    expect((await db.query(`SELECT 1 FROM drivers WHERE id = $1`, [DRIVER])).rowCount).toBe(0);
    // The deletion log itself stays (no personal data in it), marked purged.
    expect((await db.query(`SELECT count(*)::int AS n FROM account_deletions WHERE user_id = ANY($1) AND purged_at IS NOT NULL`, [[U.rider, U.driver]])).rows[0].n).toBe(2);
  });
});
