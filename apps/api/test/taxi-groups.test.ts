// Several taxis in one order, the double-order guard, and taxis ordered for someone else (passenger
// name and phone, texts, driver contact, admin view). Needs DATABASE_URL for the API part.
// Test ids end in a9/aa, phones +1613555093x.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { maxTaxis } from '@transpo/dispatch';
import { buildApp, createPool, type RouteProvider } from '../src/app';
import { passengerBookedText, passengerStatusText } from '../src/passenger-texts';
import { toLiveTrip, type TripRow } from '../src/live/dispatcher';
import type { TextMessage } from '../src/parcels';
import { staffLogin } from './staff-login';

const legs: RouteProvider = { async route() { return { distance_m: 3000, duration_s: 420 }; } };

describe('group and passenger helpers', () => {
  it('reads the market limit of taxis per order, 3 by default, 1 to 5', () => {
    expect(maxTaxis(null)).toBe(3);
    expect(maxTaxis({ max_taxis: 1 })).toBe(1);
    expect(maxTaxis({ max_taxis: 5 })).toBe(5);
    expect(maxTaxis({ max_taxis: 0 })).toBe(3);
  });
  it('texts the passenger the driver, the car and the plate', () => {
    const t = passengerStatusText({ status: 'matched', brand_name: 'Pro Taxi', driver_first_name: 'Marc', driver_number: 7, vehicle_make: 'Toyota', vehicle_model: 'Camry', vehicle_colour: 'gris', vehicle_plate: 'T12345' }, 6)!;
    expect(t).toContain('Pro Taxi');
    expect(t).toContain('Marc #7');
    expect(t).toContain('T12345');
    expect(t).toContain('6 min');
    expect(passengerStatusText({ status: 'in_progress' })).toBeNull();
    expect(passengerBookedText({ orderer: 'Julie Tremblay', brand: 'Pro Taxi', pickup: '25 rue Laurier' })).toContain('Julie a commandé un taxi pour vous');
  });
  it('gives the driver the passenger phone only once the trip is theirs', () => {
    const row = { id: 'x', service_type: 'taxi', status: 'requested', driver_id: null, pickup_lat: 0, pickup_lng: 0, dropoff_lat: 0, dropoff_lng: 0,
      pickup_address: null, dropoff_address: null, total_cents: 0, passenger_name: 'Paul', passenger_phone: '+18195550000', group_id: 'g', group_seq: 2, group_size: 3 } as unknown as TripRow;
    expect(toLiveTrip(row, 'driver').passenger_contact).toEqual({ name: 'Paul', phone: null });
    expect(toLiveTrip({ ...row, driver_id: 'd', status: 'matched' }, 'driver').passenger_contact).toEqual({ name: 'Paul', phone: '+18195550000' });
    expect(toLiveTrip({ ...row, driver_id: 'd', status: 'matched' }, 'rider').passenger_contact).toEqual({ name: 'Paul', phone: null });
    expect(toLiveTrip(row, 'rider').group).toEqual({ id: 'g', seq: 2, size: 3 });
  });
  it('shows the rider note to the driver on the offer', () => {
    const row = { id: 'x', service_type: 'taxi', status: 'requested', driver_id: null, pickup_lat: 0, pickup_lng: 0, dropoff_lat: 0, dropoff_lng: 0,
      pickup_address: null, dropoff_address: null, total_cents: 0, rider_note: 'Porte 3' } as unknown as TripRow;
    expect(toLiveTrip(row, 'driver').rider_note).toBe('Porte 3');
    expect(toLiveTrip({ ...row, has_pet: true, extra_cargo: false }, 'driver')).toMatchObject({ has_pet: true });
    expect(toLiveTrip({ ...row, has_pet: true, extra_cargo: false }, 'driver').extra_cargo).toBeUndefined();
    expect(toLiveTrip({ ...row, has_pet: true, pet_size: 'large', pet_note: 'Labrador' }, 'driver')).toMatchObject({ pet_size: 'large', pet_note: 'Labrador' });
    expect(toLiveTrip({ ...row, rider_note: null }, 'driver').rider_note).toBeUndefined();
  });
});

const url = process.env.DATABASE_URL;
const U = { rider: '10000000-0000-0000-0000-0000000000a9', staff: '10000000-0000-0000-0000-0000000000aa' };
const PHONE = { rider: '+16135550931' };
const STAFF_EMAIL = 'groups-staff@transpo.test';
const HULL = { lat: 45.4285, lng: -75.7135 };
const DEST = [{ lat: 45.4765, lng: -75.7013 }, { lat: 45.46, lng: -75.69 }, { lat: 45.45, lng: -75.74 }, { lat: 45.47, lng: -75.65 }, { lat: 45.48, lng: -75.76 }];

describe.skipIf(!url)('several taxis and passengers (PostGIS)', () => {
  const db = createPool(url);
  const texts: TextMessage[] = [];
  const app = buildApp({
    db, routes: legs, push: null, live: { rounds: 1, retryDelayMs: 0, config: { offer_timeout_sec: 1 } },
    auth: { secret: 'test-secret-test-secret-test-secret-1234', sender: { async send() {} }, exposeCodes: true },
    texts: { async send(m) { texts.push(m); } },
  });
  const tokens: Record<string, string> = {};
  const req = (method: 'GET' | 'POST', who: string, path: string, payload?: object) =>
    app.inject({ method, url: path, headers: { authorization: tokens[who]! }, ...(payload ? { payload } : {}) });
  const trip = (i: number) => ({ service_type: 'taxi', operator_type: 'taxi', pickup: HULL, dropoff: DEST[i]!, pickup_address: 'Hull' });

  async function cleanup() {
    await db.query(`DELETE FROM trips WHERE customer_id = $1`, [U.rider]);
    await db.query(`DELETE FROM staff_members WHERE user_id = $1`, [U.staff]);
    await db.query(`DELETE FROM auth_sessions WHERE user_id = ANY($1)`, [Object.values(U)]);
    await db.query(`DELETE FROM users WHERE id = ANY($1)`, [Object.values(U)]);
    await db.query(`DELETE FROM otp_challenges WHERE destination = ANY($1)`, [[PHONE.rider, STAFF_EMAIL]]);
  }

  beforeAll(async () => {
    await cleanup();
    await db.query(`INSERT INTO users (id, phone_e164, email, full_name) VALUES ($1, $3, NULL, 'Julie Groupe'), ($2, NULL, $4, 'Sam Support')`,
      [U.rider, U.staff, PHONE.rider, STAFF_EMAIL]);
    await db.query(`INSERT INTO staff_members (user_id) VALUES ($1)`, [U.staff]);
    const start = await app.inject({ method: 'POST', url: '/v1/auth/otp/start', payload: { phone: PHONE.rider, role: 'rider' } });
    const { challenge_id, dev_code } = start.json();
    tokens.rider = `Bearer ${(await app.inject({ method: 'POST', url: '/v1/auth/otp/verify', payload: { challenge_id, code: dev_code } })).json().access_token}`;
    tokens.staff = `Bearer ${(await staffLogin(app, db, STAFF_EMAIL)).json().access_token}`;
  });

  afterAll(async () => {
    await app.live.dispatcher.settle();
    await cleanup(); await app.close(); await db.end();
  });

  it('tells the app the limit and books one trip per taxi in a group', async () => {
    const brand = (await app.inject({ method: 'GET', url: `/v1/brand?lat=${HULL.lat}&lng=${HULL.lng}` })).json();
    expect(brand.max_taxis).toBe(3);
    const r = await req('POST', 'rider', '/v1/trips', { ...trip(0), taxis: 3 });
    expect(r.statusCode).toBe(201);
    const body = r.json();
    expect(body.group.size).toBe(3);
    expect(body.group.trips.map((x: { group_seq: number }) => x.group_seq)).toEqual([1, 2, 3]);
    expect(new Set(body.group.trips.map((x: { id: string }) => x.id)).size).toBe(3);
    const four = await req('POST', 'rider', '/v1/trips', { ...trip(1), taxis: 4 });
    expect(four.statusCode).toBe(400);
    expect(four.json()).toMatchObject({ error: 'too_many_taxis', max_taxis: 3 });
    const parcel = await req('POST', 'rider', '/v1/trips', { ...trip(1), service_type: 'parcel', taxis: 2, parcel: { size: 'small', weight_kg: 1, recipient_name: 'X', recipient_phone: '8195550100' } });
    expect(parcel.json().error).toBe('group_taxi_only');
  });

  it('gives back the same trips for the same press, and asks before a second order of the same ride', async () => {
    const first = await req('POST', 'rider', '/v1/trips', { ...trip(2), client_ref: 'press-0001' });
    expect(first.statusCode).toBe(201);
    const again = await req('POST', 'rider', '/v1/trips', { ...trip(2), client_ref: 'press-0001' });
    expect(again.statusCode).toBe(200);
    expect(again.json()).toMatchObject({ id: first.json().id, duplicate: true });
    await app.live.dispatcher.settle();
    await db.query(`UPDATE trips SET status = 'requested' WHERE id = $1`, [first.json().id]); // still looking for a driver
    const dup = await req('POST', 'rider', '/v1/trips', { ...trip(2), client_ref: 'press-0002' });
    expect(dup.statusCode).toBe(409);
    expect(dup.json()).toMatchObject({ error: 'duplicate_order', trip_id: first.json().id });
    const ok = await req('POST', 'rider', '/v1/trips', { ...trip(2), client_ref: 'press-0003', allow_duplicate: true });
    expect(ok.statusCode).toBe(201);
  });

  it('keeps the rider note for the driver on taxis only', async () => {
    const r = await req('POST', 'rider', '/v1/trips', { ...trip(4), rider_note: '  Porte 3, grosse valise  ', has_pet: true, extra_cargo: true, pet_size: 'small', pet_note: ' Chat dans une cage ' });
    expect(r.statusCode).toBe(201);
    const row = (await db.query(`SELECT rider_note, has_pet, extra_cargo, pet_size, pet_note FROM trips WHERE id = $1`, [r.json().id])).rows[0];
    expect(row).toEqual({ rider_note: 'Porte 3, grosse valise', has_pet: true, extra_cargo: true, pet_size: 'small', pet_note: 'Chat dans une cage' });
    const long = await req('POST', 'rider', '/v1/trips', { ...trip(4), rider_note: 'x'.repeat(201), allow_duplicate: true });
    expect(long.statusCode).toBe(400);
  });

  it('orders for someone else: texts the passenger, shows both people to staff', async () => {
    texts.length = 0;
    const r = await req('POST', 'rider', '/v1/trips', { ...trip(3), taxis: 2, passenger_contacts: [{ name: 'Paul Passager', phone: '819 555-0177' }, null] });
    expect(r.statusCode).toBe(201);
    const [t1, t2] = r.json().group.trips;
    expect(t1).toMatchObject({ passenger_name: 'Paul Passager', passenger_phone: '+18195550177' });
    expect(t2.passenger_name).toBeNull();
    await app.live.dispatcher.settle();
    // Only the passenger of taxi 1: the booking, then "no taxi available" (no driver online in this test).
    expect(new Set(texts.map((m) => m.to))).toEqual(new Set(['+18195550177']));
    expect(texts[0]!.body).toContain('Julie a commandé un taxi pour vous');
    expect(texts.at(-1)!.body).toContain('no taxi is available');
    // The first text carries the passenger's live tracking link.
    const token = /\/track\/([A-Za-z0-9_-]{20,64})/.exec(texts[0]!.body)?.[1];
    expect(token).toBeTruthy();
    const page = (await app.inject({ method: 'GET', url: `/v1/track/${token}` })).json();
    expect(page).toMatchObject({ kind: 'taxi', recipient_first_name: 'Paul', sender_first_name: 'Julie', pickup_address: 'Hull', status: 'not_delivered' });
    expect(page.courier_location).toBeNull();
    const detail = (await req('GET', 'staff', `/v1/admin/trips/${t1.id}`)).json();
    expect(detail.passenger).toEqual({ name: 'Paul Passager', phone: '+18195550177' });
    expect(detail.rider_name).toBe('Julie Groupe');
    expect(detail.group.map((g: { seq: number }) => g.seq)).toEqual([1, 2]);
  });
});
