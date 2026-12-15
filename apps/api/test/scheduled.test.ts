// Booking a ride for later: "arrive by" pickup suggestion, booking window, reminders, dispatch at the lead
// time, and the staff "Scheduled rides" actions. Needs DATABASE_URL. Test ids end in b5*, phones +1613555078x.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, createPool, type RouteProvider } from '../src/app';
import { staffLogin } from './staff-login';

const url = process.env.DATABASE_URL;
// 40-minute trip, like 410 boul. Greber to the airport.
const route: RouteProvider = { async route() { return { distance_m: 30_000, duration_s: 40 * 60 }; } };

const U = { rider: '10000000-0000-0000-0000-0000000000b1', drv: '10000000-0000-0000-0000-0000000000b2', staff: '10000000-0000-0000-0000-0000000000b4' };
const D = { drv: '20000000-0000-0000-0000-0000000000b2' };
const PHONE = { rider: '+16135550781', drv: '+16135550782' };
const STAFF_EMAIL = 'scheduled-staff@transpo.test';
const HULL = { lat: 45.4285, lng: -75.7135 };
const GATINEAU_NORTH = { lat: 45.4765, lng: -75.7013 };
const MIN = 60_000;
const at = (ms: number) => new Date(Math.floor(ms / MIN) * MIN);

describe.skipIf(!url)('booked rides (PostGIS)', () => {
  const db = createPool(url);
  const app = buildApp({
    db, routes: route, push: null, live: { rounds: 1, retryDelayMs: 0, config: { offer_timeout_sec: 1 } },
    auth: { secret: 'test-secret-test-secret-test-secret-1234', sender: { async send() {} }, exposeCodes: true },
  });
  const tokens: Record<string, string> = {};
  const req = (method: 'GET' | 'POST' | 'PATCH', who: string, path: string, payload?: object) =>
    app.inject({ method, url: path, headers: { authorization: tokens[who]! }, ...(payload ? { payload } : {}) });

  async function cleanup() {
    await db.query(`DELETE FROM trips WHERE customer_id = $1`, [U.rider]);
    await db.query(`DELETE FROM drivers WHERE id = ANY($1)`, [Object.values(D)]);
    await db.query(`DELETE FROM staff_members WHERE user_id = $1`, [U.staff]);
    await db.query(`DELETE FROM auth_sessions WHERE user_id = ANY($1)`, [Object.values(U)]);
    await db.query(`DELETE FROM users WHERE id = ANY($1)`, [Object.values(U)]);
    await db.query(`DELETE FROM otp_challenges WHERE destination = ANY($1)`, [[...Object.values(PHONE), STAFF_EMAIL]]);
  }

  beforeAll(async () => {
    await cleanup();
    await db.query(`INSERT INTO users (id, phone_e164, email, full_name) VALUES ($1, $4, NULL, 'Rita Réserve'), ($2, $5, NULL, 'Denis Taxi'), ($3, NULL, $6, 'Sam Support')`,
      [U.rider, U.drv, U.staff, PHONE.rider, PHONE.drv, STAFF_EMAIL]);
    await db.query(`INSERT INTO staff_members (user_id) VALUES ($1)`, [U.staff]);
    await db.query(`INSERT INTO drivers (id, user_id, driver_class, vehicle_type, status, taxi_approved, active_mode) VALUES ($1, $2, 'taxi_and_delivery', 'car', 'approved', true, 'offline')`, [D.drv, U.drv]);
    const start = await app.inject({ method: 'POST', url: '/v1/auth/otp/start', payload: { phone: PHONE.rider, role: 'rider' } });
    const { challenge_id, dev_code } = start.json();
    tokens.rider = `Bearer ${(await app.inject({ method: 'POST', url: '/v1/auth/otp/verify', payload: { challenge_id, code: dev_code } })).json().access_token}`;
    tokens.staff = `Bearer ${(await staffLogin(app, db, STAFF_EMAIL)).json().access_token}`;
  });

  afterAll(async () => {
    await app.live.dispatcher.settle();
    await cleanup(); await app.close(); await db.end();
  });

  const trip = { service_type: 'taxi', operator_type: 'taxi', pickup: HULL, dropoff: GATINEAU_NORTH, pickup_address: '410 boul. Greber' };

  it('suggests the pickup time from "I want to be there at" and shows the estimate', async () => {
    const arrive = at(Date.now() + 5 * 3600_000);
    const q = (await req('POST', 'rider', '/v1/quotes', { ...trip, arrive_by: arrive.toISOString() })).json();
    // 40 min trip + 30 min margin, rounded down to 5 minutes.
    const want = Math.floor((arrive.getTime() - 70 * MIN) / (5 * MIN)) * 5 * MIN;
    expect(new Date(q.schedule.pickup_at).getTime()).toBe(want);
    expect(q.schedule).toMatchObject({ trip_min: 40, buffer_min: 30, error: null, min_ahead_min: 60 });
    expect(new Date(q.schedule.offers_at).getTime()).toBe(want - 60 * MIN); // offered to drivers an hour before
    expect(q.pricing.basis).toBe('meter');
  });

  it('refuses bookings closer than an hour or past 30 days, and books "arrive by" rides', async () => {
    expect((await req('POST', 'rider', '/v1/trips', { ...trip, scheduled_for: at(Date.now() + 30 * MIN).toISOString() })).json().error).toBe('scheduled_too_soon');
    expect((await req('POST', 'rider', '/v1/trips', { ...trip, scheduled_for: at(Date.now() + 31 * 86_400_000).toISOString() })).json().error).toBe('scheduled_too_far');
    const arrive = at(Date.now() + 4 * 3600_000);
    const r = await req('POST', 'rider', '/v1/trips', { ...trip, arrive_by: arrive.toISOString() });
    expect(r.statusCode).toBe(201);
    const t = r.json();
    expect(new Date(t.arrive_by).getTime()).toBe(arrive.getTime());
    expect(new Date(t.dispatch_at).getTime()).toBe(new Date(t.scheduled_for).getTime() - 60 * MIN);
    // Not dispatched yet: the rider sees a booked ride, not "looking for a driver".
    expect((await req('GET', 'rider', `/v1/trips/${t.id}`)).json()).toMatchObject({ status: 'requested', booked: true });
    expect(await app.live.dispatcher.isRunning(t.id)).toBe(false);
  });

  it('lets the rider change the time, reminds them, and starts dispatch at the lead time', async () => {
    const t = (await req('POST', 'rider', '/v1/trips', { ...trip, scheduled_for: at(Date.now() + 3 * 3600_000).toISOString() })).json();
    const later = at(Date.now() + 5 * 3600_000);
    expect((await req('PATCH', 'rider', `/v1/trips/${t.id}/schedule`, { scheduled_for: at(Date.now() + 10 * MIN).toISOString() })).json().error).toBe('scheduled_too_soon');
    expect((await req('PATCH', 'rider', `/v1/trips/${t.id}/schedule`, { scheduled_for: later.toISOString() })).statusCode).toBe(200);

    const tick = (ms: number) => app.scheduled.checkScheduled(new Date(ms));
    expect((await tick(Date.now())).reminded).not.toContain(t.id);
    expect((await tick(later.getTime() - 89 * MIN)).reminded).toContain(t.id); // 90 min before
    expect((await tick(later.getTime() - 80 * MIN)).reminded).not.toContain(t.id); // once
    expect((await tick(later.getTime() - 61 * MIN)).started.find((x) => x.id === t.id)).toBeUndefined();
    expect((await tick(later.getTime() - 60 * MIN)).started.find((x) => x.id === t.id)).toEqual({ id: t.id, result: 'dispatching' });
    expect((await db.query(`SELECT dispatched_at IS NOT NULL AS d FROM trips WHERE id = $1`, [t.id])).rows[0].d).toBe(true);
    // Once dispatch started, the time can't move.
    expect((await req('PATCH', 'rider', `/v1/trips/${t.id}/schedule`, { scheduled_for: at(Date.now() + 6 * 3600_000).toISOString() })).json().error).toBe('not_waiting_for_dispatch');
  });

  it('lets staff book for a rider by phone, change the time, pick a driver, dispatch now, all logged', async () => {
    const when = at(Date.now() + 26 * 3600_000);
    expect((await req('POST', 'staff', '/v1/admin/scheduled', { rider_phone: '613 555 0700', pickup: HULL, dropoff: GATINEAU_NORTH, scheduled_for: when.toISOString() })).json().error).toBe('rider_not_found');
    const b = await req('POST', 'staff', '/v1/admin/scheduled', {
      rider_phone: '613-555-0781', pickup: HULL, dropoff: GATINEAU_NORTH, pickup_address: '410 boul. Greber', scheduled_for: when.toISOString(), passengers: 2, reason: 'Appel du client',
    });
    expect(b.statusCode).toBe(201);
    const id = b.json().id;
    const list = (await req('GET', 'staff', '/v1/admin/scheduled')).json().trips;
    expect(list.find((x: { id: string }) => x.id === id)).toMatchObject({ rider_name: 'Rita Réserve', booked_by_name: 'Sam Support', status: 'requested', passengers: 2 });

    const moved = at(when.getTime() + 30 * MIN);
    expect((await req('PATCH', 'staff', `/v1/admin/scheduled/${id}`, { scheduled_for: moved.toISOString(), reason: 'Vol retardé' })).statusCode).toBe(200);
    expect((await req('POST', 'staff', `/v1/admin/scheduled/${id}/preassign`, { driver_id: D.drv })).json()).toEqual({ trip_id: id, preassigned_driver_id: D.drv });
    // The driver is offline at dispatch time: the ride goes to normal dispatch instead.
    expect((await req('POST', 'staff', `/v1/admin/scheduled/${id}/dispatch-now`, { reason: 'Test' })).json()).toMatchObject({ trip_id: id, result: 'dispatching' });
    const actions = (await db.query(`SELECT action, to_driver_id, reason FROM trip_staff_actions WHERE trip_id = $1 ORDER BY created_at`, [id])).rows;
    expect(actions.map((a) => a.action)).toEqual(['book', 'reschedule', 'preassign', 'dispatch_now']);
    expect(actions[0].reason).toBe('Appel du client');
  });

  it('keeps settings editable, with offers starting no later than the booking limit', async () => {
    const markets = (await req('GET', 'staff', '/v1/admin/markets')).json().markets;
    expect(markets.find((m: { market: string }) => m.market === 'CA-QC')?.scheduling).toEqual({ lead_min: 60, min_ahead_min: 60, max_days: 30, reminder_min: 90, arrive_buffer_min: 30 });
    const bad = await app.inject({ method: 'PUT', url: '/v1/admin/markets/CA-QC', headers: { authorization: tokens.staff! },
      payload: { scheduling: { lead_min: 90, min_ahead_min: 60, max_days: 30, reminder_min: 90, arrive_buffer_min: 30 } } });
    expect(bad.statusCode).toBe(400);
  });
});
