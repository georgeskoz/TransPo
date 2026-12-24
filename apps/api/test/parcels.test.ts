// Package delivery end to end: tiers and demand pricing, courier dispatch with instructions,
// PIN or photo proof of delivery, and the public tracking link. Needs DATABASE_URL (PostGIS).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { permitFieldKeys } from '@transpo/onboarding';
import type { DemandSnapshot } from '@transpo/pricing';
import { buildApp, createPool, type RouteProvider } from '../src/app';
import { bundledSchema } from '../src/schemas';
import { LocalObjectStore } from '../src/storage';
import { trackingBaseUrl, type TextMessage } from '../src/parcels';
import { parcelPhoto } from './parcel-photo';

const url = process.env.DATABASE_URL;
const fixedRoute: RouteProvider = { async route() { return { distance_m: 5_000, duration_s: 600 }; } };

const RIDEAU_CENTRE = { lat: 45.4255, lng: -75.6925 }; // Ottawa
const PARLIAMENT = { lat: 45.4236, lng: -75.7009 }; // Ottawa
const LAC_LEAMY = { lat: 45.4416, lng: -75.7314 }; // Gatineau
const DAY = '2026-12-09T15:00:00Z';

const SENDER = '10000000-0000-0000-0000-0000000000d1';
const OTHER = '10000000-0000-0000-0000-0000000000d2';
const C = { car: '20000000-0000-0000-0000-0000000000d3', bike: '20000000-0000-0000-0000-0000000000d4' };
const USERS = [SENDER, OTHER, '10000000-0000-0000-0000-0000000000d3', '10000000-0000-0000-0000-0000000000d4'];
const PHONES = ['+18195550811', '+18195550812', '+18195550813', '+18195550814'];
const USER_OF: Record<string, string> = { [SENDER]: USERS[0]!, [OTHER]: USERS[1]!, [C.car]: USERS[2]!, [C.bike]: USERS[3]! };

type Msg = Record<string, any>;
class Feed {
  msgs: Msg[] = [];
  private waiters: { pred: (m: Msg) => boolean; resolve: (m: Msg) => void }[] = [];
  constructor(public ws: WebSocket) {
    ws.on('message', (d) => {
      const m = JSON.parse(d.toString());
      this.msgs.push(m);
      this.waiters = this.waiters.filter((w) => (w.pred(m) ? (w.resolve(m), false) : true));
    });
  }
  next(pred: (m: Msg) => boolean, ms = 4000): Promise<Msg> {
    const hit = this.msgs.find(pred);
    if (hit) { this.msgs.splice(this.msgs.indexOf(hit), 1); return Promise.resolve(hit); }
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`timed out; got ${JSON.stringify(this.msgs.map((x) => x.type))}`)), ms);
      this.waiters.push({ pred, resolve: (m) => { clearTimeout(t); this.msgs.splice(this.msgs.indexOf(m), 1); resolve(m); } });
    });
  }
  send(m: Msg) { this.ws.send(JSON.stringify(m)); }
  offers() { return this.msgs.filter((m) => m.type === 'offer'); }
}

describe.skipIf(!url)('package delivery (PostGIS + websockets)', () => {
  const db = createPool(url);
  const storageDir = mkdtempSync(join(tmpdir(), 'transpo-pod-'));
  const store = new LocalObjectStore(storageDir, 'test-secret');
  const texts: TextMessage[] = [];
  let demand: DemandSnapshot = { open_requests: 0, available_couriers: 3 };
  const app = buildApp({
    db, routes: fixedRoute, store,
    auth: { secret: 'test-secret-test-secret-test-secret-1234', sender: { async send() {} }, exposeCodes: true },
    live: { rounds: 1, retryDelayMs: 0, config: { offer_timeout_sec: 1 } },
    texts: { async send(m) { texts.push(m); } },
    demand: async () => demand,
  });
  let base = '';
  const open: WebSocket[] = [];
  const tokens: Record<string, string> = {};

  async function signIn(id: string, role: 'rider' | 'driver') {
    const phone = PHONES[USERS.indexOf(USER_OF[id]!)]!;
    const start = await app.inject({ method: 'POST', url: '/v1/auth/otp/start', payload: { phone, role } });
    const { challenge_id, dev_code } = start.json();
    tokens[id] = (await app.inject({ method: 'POST', url: '/v1/auth/otp/verify', payload: { challenge_id, code: dev_code } })).json().access_token;
  }
  const auth = (id: string) => ({ authorization: `Bearer ${tokens[id]}` });
  const post = (path: string, payload: object, id: string) => app.inject({ method: 'POST', url: path, payload, headers: auth(id) });
  const get = (path: string, id?: string) => app.inject({ method: 'GET', url: path, headers: id ? auth(id) : {} });
  const track = (token: string) => app.inject({ method: 'GET', url: `/v1/track/${token}` });

  async function connect(id: string, at?: { lat: number; lng: number }) {
    const ws = new WebSocket(`${base.replace('http', 'ws')}/v1/live`, ['transpo.v1', `bearer.${tokens[id]}`]);
    open.push(ws);
    const f = new Feed(ws);
    await f.next((m) => m.type === 'hello');
    if (at) { f.send({ type: 'location', ...at }); await new Promise((r) => setTimeout(r, 50)); }
    return f;
  }

  const parcel = (over: object = {}) => ({
    service_type: 'parcel', pickup: RIDEAU_CENTRE, dropoff: LAC_LEAMY,
    pickup_address: '50 Rideau St, Ottawa', dropoff_address: '1 Bd du Casino, Gatineau',
    parcel: {
      size: 'small', weight_kg: 2, recipient_name: 'Marie Tremblay', recipient_phone: '819 555-0100',
      pickup_instructions: 'Buzz 204, ask for Sam', dropoff_instructions: 'Side door by the garage', ...over,
    },
  });

  async function book(over: object = {}, who = SENDER) {
    const res = await post('/v1/trips', parcel(over), who);
    expect(res.statusCode).toBe(201);
    return res.json();
  }

  /** Book, have the car courier accept, and drive to picked_up. */
  async function carrying(over: object = {}) {
    const courier = await connect(C.car, RIDEAU_CENTRE);
    const trip = await book(over);
    const offer = await courier.next((m) => m.type === 'offer');
    courier.send({ type: 'offer_response', trip_id: trip.id, accept: true });
    await courier.next((m) => m.type === 'trip' && m.trip.status === 'matched');
    expect((await post(`/v1/trips/${trip.id}/status`, { status: 'arrived' }, C.car)).statusCode).toBe(200);
    expect((await post(`/v1/trips/${trip.id}/status`, { status: 'picked_up', photo_key: await uploadPhoto(trip.id, 'pickup-photo') }, C.car)).statusCode).toBe(200);
    return { trip, courier, offer };
  }

  const uploadPhoto = (tripId: string, bytes?: string) => parcelPhoto(app, tripId, auth(C.car), bytes);

  async function grant(driverId: string) {
    const schema = bundledSchema(['CA'], 'delivery_only')!;
    const { rows } = await db.query(`SELECT id FROM jurisdictions WHERE code = 'CA'`);
    for (const key of permitFieldKeys(schema)) {
      await db.query(`INSERT INTO driver_permits (driver_id, jurisdiction_id, permit_type, verified_status) VALUES ($1, $2, $3, 'verified')`, [driverId, rows[0].id, key]);
    }
  }

  beforeAll(async () => {
    await app.listen({ port: 0, host: '127.0.0.1' });
    const addr = app.server.address();
    base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
    await db.query(`DELETE FROM trips WHERE customer_id = ANY($1)`, [[SENDER, OTHER]]);
    await db.query(`DELETE FROM drivers WHERE id = ANY($1)`, [Object.values(C)]);
    await db.query(`DELETE FROM otp_challenges WHERE destination = ANY($1)`, [PHONES]);
    await db.query(`INSERT INTO users (id, phone_e164, full_name) SELECT * FROM unnest($1::uuid[], $2::text[], $3::text[])
      ON CONFLICT (id) DO UPDATE SET phone_e164 = EXCLUDED.phone_e164, full_name = EXCLUDED.full_name`,
      [USERS, PHONES, ['Sam Lavoie', 'Other Person', 'Car Courier', 'Bike Courier']]);
    await db.query(`INSERT INTO drivers (id, user_id, driver_class, vehicle_type, status, active_mode) VALUES
      ($1, $3, 'delivery_only', 'car', 'approved', 'parcel'), ($2, $4, 'delivery_only', 'bicycle', 'approved', 'parcel')`,
      [C.car, C.bike, USERS[2], USERS[3]]);
    await grant(C.car);
    await grant(C.bike);
    await signIn(SENDER, 'rider');
    await signIn(OTHER, 'rider');
    for (const id of Object.values(C)) await signIn(id, 'driver');
  });

  beforeEach(async () => {
    open.splice(0).forEach((ws) => ws.close());
    await new Promise((r) => setTimeout(r, 50));
    await app.live.dispatcher.settle();
    await db.query(`UPDATE trips SET status = 'cancelled' WHERE customer_id = ANY($1) AND status NOT IN ('completed', 'cancelled', 'unfulfilled')`, [[SENDER, OTHER]]);
    for (const id of Object.values(C)) await app.live.hub.store.remove(id);
    texts.length = 0;
    demand = { open_requests: 0, available_couriers: 3 };
  });

  afterAll(async () => {
    open.forEach((ws) => ws.close());
    await app.live.dispatcher.settle();
    await db.query(`DELETE FROM trips WHERE customer_id = ANY($1)`, [[SENDER, OTHER]]);
    await db.query(`DELETE FROM drivers WHERE id = ANY($1)`, [Object.values(C)]);
    await db.query(`DELETE FROM auth_sessions WHERE user_id = ANY($1)`, [USERS]);
    await app.close();
    await db.end();
    rmSync(storageDir, { recursive: true, force: true });
  });

  // ------------------------------------------------------------------ pricing
  it('reports the size/weight tier but prices by distance only: $4.50, then $1 per extra km', async () => {
    const q = (p: object) => app.inject({ method: 'POST', url: '/v1/quotes', payload: { service_type: 'parcel', pickup: RIDEAU_CENTRE, dropoff: PARLIAMENT, requested_at: DAY, parcel: p } });
    const small = (await q({ size: 'small', weight_kg: 2 })).json();
    const heavy = (await q({ size: 'small', weight_kg: 40, is_express: true })).json();
    expect(small.parcel_tier).toEqual({ tier: 'small', heavy: false, upgraded: false });
    expect(heavy.parcel_tier).toEqual({ tier: 'large', heavy: true, upgraded: true });
    expect(small.estimate.fare_cents).toBe(450 + 4 * 100); // fixed 5 km route
    expect(heavy.estimate.fare_cents).toBe(small.estimate.fare_cents);
    // Express: 30 % of the pre-tax price by default, taxed on top.
    expect(small.estimate.surcharges).toEqual([]);
    expect(heavy.estimate.surcharges).toEqual([{ code: 'PARCEL_EXPRESS', label: expect.any(String), amount_cents: 255 }]);
    expect(heavy.estimate.taxes).toEqual([expect.objectContaining({ code: 'HST', amount_cents: Math.round((850 + 255) * 0.13) })]);
    expect(heavy.estimate.driver_payout.platform_fee_cents).toBe(small.estimate.driver_payout.platform_fee_cents); // the extra goes to the courier
    expect(small.estimate.taxes).toEqual([expect.objectContaining({ code: 'HST', amount_cents: 111 })]);
    expect((await q({ size: 'large', weight_kg: 60 })).statusCode).toBe(400);
  });

  it('raises delivery prices with demand, never taxi prices', async () => {
    const body = { pickup: RIDEAU_CENTRE, dropoff: PARLIAMENT, requested_at: DAY };
    const calm = (await app.inject({ method: 'POST', url: '/v1/quotes', payload: { ...body, service_type: 'parcel' } })).json();
    demand = { open_requests: 5, available_couriers: 1 };
    const busy = (await app.inject({ method: 'POST', url: '/v1/quotes', payload: { ...body, service_type: 'parcel' } })).json();
    const taxi = (await app.inject({ method: 'POST', url: '/v1/quotes', payload: { ...body, service_type: 'taxi' } })).json();
    expect(calm.estimate.surge_multiplier).toBe(1);
    expect(busy.estimate.surge_multiplier).toBe(1.3);
    expect(busy.estimate.fare_cents).toBe(Math.round(calm.estimate.fare_cents * 1.3));
    expect(taxi.estimate.surge_multiplier).toBe(1);
  });

  // ------------------------------------------------------------------ booking, dispatch, proof, tracking
  it('runs a delivery end to end with a doorstep photo, and the tracking link follows it', async () => {
    const sender = await connect(SENDER);
    const { trip, offer } = await carrying({ proof_required: 'pin_or_photo' });

    // Booking: PIN and tracking link, and a text to the recipient carrying both.
    expect(trip.delivery_pin).toMatch(/^\d{4}$/);
    expect(trip.tracking_url).toBe(`${trackingBaseUrl()}/${trip.tracking_token}`);
    expect(texts).toEqual([{ to: '+18195550100', body: expect.stringContaining(trip.tracking_url) }]);
    expect(texts[0]!.body).toContain(trip.delivery_pin);
    expect(texts[0]!.body).toContain('Sam vous envoie un colis');

    // The courier's offer carries both sets of instructions and the proof rule.
    expect(offer.trip.parcel).toMatchObject({
      size: 'small', proof_required: 'pin_or_photo', recipient_name: 'Marie Tremblay',
      pickup_instructions: 'Buzz 204, ask for Sam', dropoff_instructions: 'Side door by the garage',
    });
    expect(offer.trip.parcel.recipient_phone).toBeUndefined();

    // On the way: the public page shows the courier and an ETA, nothing about the sender's address.
    await app.live.hub.updateLocation(C.car, PARLIAMENT.lat, PARLIAMENT.lng);
    const moving = (await track(trip.tracking_token)).json();
    expect(moving).toMatchObject({ status: 'on_the_way', sender_first_name: 'Sam', recipient_first_name: 'Marie', courier_location: PARLIAMENT, needs_pin: true });
    expect(moving.eta_sec).toBeGreaterThan(0);
    expect(moving.timeline.picked_up_at).toBeTruthy();
    expect(JSON.stringify(moving)).not.toMatch(/Rideau|Buzz|555|pickup/i);
    expect(moving.brand).toMatchObject({ name: expect.any(String) });
    expect(moving.brand).not.toHaveProperty('platform_fee');

    // The texted link opens the page this API serves.
    const page = await app.inject({ method: 'GET', url: new URL(trip.tracking_url).pathname });
    expect(page.statusCode).toBe(200);
    expect(page.headers['content-type']).toMatch(/^text\/html/);
    expect(page.body).toContain('Suivi de colis');

    // Photo proof.
    const key = await uploadPhoto(trip.id);
    const done = await post(`/v1/trips/${trip.id}/status`, { status: 'completed', photo_key: key }, C.car);
    expect(done.statusCode).toBe(200);
    expect(done.json().parcel).toMatchObject({ pod_method: 'photo' });
    const pushed = await sender.next((m) => m.type === 'trip' && m.trip.status === 'completed');
    expect(pushed.trip.parcel.pod_method).toBe('photo');

    const delivered = (await track(trip.tracking_token)).json();
    expect(delivered).toMatchObject({ status: 'delivered', proof_method: 'photo', courier_location: null, needs_pin: false });

    // The sender sees the photo through a short-lived link; nobody else does.
    const proof = (await get(`/v1/trips/${trip.id}/proof`, SENDER)).json();
    expect(proof.method).toBe('photo');
    const img = await app.inject({ method: 'GET', url: proof.photo_url });
    expect(img.body).toBe('fake-jpeg-bytes');
    expect((await get(`/v1/trips/${trip.id}/proof`, OTHER)).statusCode).toBe(404);
  });

  it('hides the courier from the tracking page until the parcel is collected', async () => {
    const courier = await connect(C.car, PARLIAMENT);
    const trip = await book();
    expect((await track(trip.tracking_token)).json()).toMatchObject({ status: 'finding_courier', courier_location: null });
    await courier.next((m) => m.type === 'offer');
    courier.send({ type: 'offer_response', trip_id: trip.id, accept: true });
    await courier.next((m) => m.type === 'trip' && m.trip.status === 'matched');
    expect((await track(trip.tracking_token)).json()).toMatchObject({ status: 'courier_assigned', courier_location: null, eta_sec: null });
  });

  it('needs the PIN and a photo when the sender asked for hand delivery', async () => {
    const { trip } = await carrying({ proof_required: 'pin' });
    const photo_key = await uploadPhoto(trip.id);
    expect((await post(`/v1/trips/${trip.id}/status`, { status: 'completed', photo_key }, C.car)).json().error).toBe('delivery_pin_required');
    const wrong = trip.delivery_pin === '1234' ? '4321' : '1234';
    expect((await post(`/v1/trips/${trip.id}/status`, { status: 'completed', pin: wrong, photo_key }, C.car)).json().error).toBe('wrong_delivery_pin');
    expect((await post(`/v1/trips/${trip.id}/status`, { status: 'completed', pin: trip.delivery_pin }, C.car)).json().error).toBe('delivery_photo_required');
    const ok = await post(`/v1/trips/${trip.id}/status`, { status: 'completed', pin: trip.delivery_pin, photo_key }, C.car);
    expect(ok.json()).toMatchObject({ status: 'completed', parcel: { pod_method: 'pin' } });
    expect((await get(`/v1/trips/${trip.id}/proof`, SENDER)).json()).toMatchObject({ method: 'pin', photo_url: expect.any(String) });
  });

  it('takes the whole delivery at booking: contact and place at each end, contents declared', async () => {
    const details = {
      contents: 'Clés', declared: true,
      pickup_details: { place: 'office', unit: 'Suite 300', spot: 'door', contact_name: 'Paul Roy', contact_phone: '819 555-0177' },
      dropoff_details: { place: 'apartment', unit: '204, code 12', spot: 'curb' },
    };
    expect((await post('/v1/trips', parcel({ ...details, declared: undefined }), SENDER)).statusCode).toBe(400);

    const { trip, courier, offer } = await carrying(details);
    // The person handing it over is told a courier is coming, with the code to write.
    expect(texts.map((x) => x.to)).toEqual(['+18195550177', '+18195550100']);
    expect(texts[0]!.body).toContain(trip.parcel.label_code);
    expect(texts[0]!.body).not.toContain(trip.delivery_pin);

    // The offer has no unit, entry code or phone number: only the courier who takes it gets them.
    expect(offer.trip.parcel).toMatchObject({ contents: 'Clés', sender_confirmed_at: expect.any(String) });
    expect(JSON.stringify(offer)).not.toMatch(/Suite 300|code 12|5550177|555-0100/);
    const arrived = await courier.next((m) => m.type === 'trip' && m.trip.status === 'arrived');
    expect(arrived.trip.parcel).toMatchObject({
      contact: { name: 'Paul Roy', phone: '+18195550177' }, pickup_details: { place: 'office', unit: 'Suite 300', spot: 'door' },
      dropoff_details: details.dropoff_details,
    });
    const aboard = await courier.next((m) => m.type === 'trip' && m.trip.status === 'picked_up');
    expect(aboard.trip.parcel.contact).toEqual({ name: 'Marie Tremblay', phone: '+18195550100' });
    expect(JSON.stringify((await track(trip.tracking_token)).json())).not.toMatch(/Paul|Suite|code 12|555/);
  });

  it('sends no pickup text when the customer hands the package over themselves', async () => {
    await book({ pickup_details: { spot: 'curb', contact_name: 'Sam', contact_phone: PHONES[0] } });
    expect(texts.map((x) => x.to)).toEqual(['+18195550100']);
  });

  it('confirms the handover: sender declares the contents, courier photographs the parcel, sender sees it', async () => {
    const sender = await connect(SENDER);
    const courier = await connect(C.car, RIDEAU_CENTRE);
    const trip = await book();
    const confirm = (body: object, who = SENDER) => post(`/v1/trips/${trip.id}/parcel/confirm`, body, who);
    const good = { contents: 'Documents', declared: true };
    expect((await confirm(good)).json().error).toBe('trip_changed'); // nobody is coming yet
    await courier.next((m) => m.type === 'offer');
    courier.send({ type: 'offer_response', trip_id: trip.id, accept: true });
    await courier.next((m) => m.type === 'trip' && m.trip.status === 'matched');

    expect((await confirm(good, OTHER)).statusCode).toBe(404);
    expect((await confirm({ contents: 'Documents', declared: false })).statusCode).toBe(400);
    expect((await confirm(good)).json().parcel).toMatchObject({ contents: 'Documents', sender_confirmed_at: expect.any(String), weight_kg: 2, recipient_name: 'Marie Tremblay' });
    const seen = await courier.next((m) => m.type === 'trip' && !!m.trip.parcel.sender_confirmed_at);
    expect(seen.trip.parcel.contents).toBe('Documents');

    expect((await post(`/v1/trips/${trip.id}/status`, { status: 'arrived' }, C.car)).statusCode).toBe(200);
    const pickedUp = (body: object) => post(`/v1/trips/${trip.id}/status`, { status: 'picked_up', ...body }, C.car);
    expect((await pickedUp({})).json().error).toBe('pickup_photo_required');
    expect((await pickedUp({ photo_key: `pod/${trip.id}/pickup-missing.jpg` })).json().error).toBe('photo_missing');
    const pickupKey = await uploadPhoto(trip.id, 'pickup-photo');
    expect((await get(`/v1/trips/${trip.id}/proof`, SENDER)).statusCode).toBe(404);
    expect((await pickedUp({ photo_key: pickupKey })).statusCode).toBe(200);
    await sender.next((m) => m.type === 'trip' && m.trip.status === 'picked_up' && !!m.trip.parcel.picked_up_at);

    // Both sides can compare with the pickup photo; it can't pass for the drop-off photo.
    for (const who of [SENDER, C.car]) {
      const p = (await get(`/v1/trips/${trip.id}/proof`, who)).json();
      expect(p).toMatchObject({ method: null, delivered_at: null, photo_url: null });
      expect((await app.inject({ method: 'GET', url: p.pickup_photo_url })).body).toBe('pickup-photo');
    }
    expect((await post(`/v1/trips/${trip.id}/status`, { status: 'completed', pin: trip.delivery_pin, photo_key: pickupKey }, C.car)).json().error).toBe('invalid_photo_key');
    expect((await confirm(good)).json().error).toBe('trip_changed'); // too late to change the declaration
  });

  it('PARCEL_PHOTOS=optional lets an older driver app confirm without photos', async () => {
    process.env.PARCEL_PHOTOS = 'optional';
    try {
      const courier = await connect(C.car, RIDEAU_CENTRE);
      const trip = await book();
      await courier.next((m) => m.type === 'offer');
      courier.send({ type: 'offer_response', trip_id: trip.id, accept: true });
      await courier.next((m) => m.type === 'trip' && m.trip.status === 'matched');
      for (const body of [{ status: 'arrived' }, { status: 'picked_up' }, { status: 'completed', pin: trip.delivery_pin }]) {
        expect((await post(`/v1/trips/${trip.id}/status`, body, C.car)).statusCode).toBe(200);
      }
    } finally { delete process.env.PARCEL_PHOTOS; }
  });

  it('needs a photo for leave-at-door, and only a photo of this trip', async () => {
    const { trip } = await carrying({ proof_required: 'photo' });
    expect(trip.delivery_pin).toBeUndefined();
    expect(texts[0]!.body).not.toMatch(/code|Delivery code/i);
    expect((await post(`/v1/trips/${trip.id}/status`, { status: 'completed', pin: '1234' }, C.car)).json().error).toBe('delivery_photo_required');
    expect((await post(`/v1/trips/${trip.id}/status`, { status: 'completed', photo_key: `pod/${trip.id}/missing.jpg` }, C.car)).json().error).toBe('photo_missing');
    expect((await post(`/v1/trips/${trip.id}/status`, { status: 'completed', photo_key: 'pod/00000000-0000-0000-0000-000000000000/x.jpg' }, C.car)).json().error).toBe('invalid_photo_key');
    const ok = await post(`/v1/trips/${trip.id}/status`, { status: 'completed', photo_key: await uploadPhoto(trip.id) }, C.car);
    expect(ok.statusCode).toBe(200);
  });

  it('refuses a photo upload before the parcel is collected or from another courier', async () => {
    const courier = await connect(C.car, RIDEAU_CENTRE);
    const trip = await book({ proof_required: 'photo' });
    await courier.next((m) => m.type === 'offer');
    courier.send({ type: 'offer_response', trip_id: trip.id, accept: true });
    await courier.next((m) => m.type === 'trip' && m.trip.status === 'matched');
    expect((await post(`/v1/trips/${trip.id}/proof-photo/upload-url`, { content_type: 'image/jpeg' }, C.car)).json().error).toBe('not_carrying_parcel');
    expect((await post(`/v1/trips/${trip.id}/proof-photo/upload-url`, { content_type: 'image/jpeg' }, C.bike)).statusCode).toBe(404);
    expect((await post(`/v1/trips/${trip.id}/proof-photo/upload-url`, { content_type: 'application/pdf' }, C.car)).statusCode).toBe(415);
  });

  it('sends a 20 kg parcel to a car, never to a bicycle', async () => {
    const bike = await connect(C.bike, RIDEAU_CENTRE);
    const car = await connect(C.car, PARLIAMENT); // farther than the bike
    const trip = await book({ size: 'small', weight_kg: 20 });
    expect(trip.parcel).toMatchObject({ tier: 'large', upgraded: true });
    const offer = await car.next((m) => m.type === 'offer');
    expect(offer.trip.parcel.size).toBe('large');
    expect(bike.offers()).toHaveLength(0);
  });

  it('several pickups on one run: label codes, one stop order, express first, honest ETAs', async () => {
    const sender = await connect(SENDER);
    const courier = await connect(C.car, RIDEAU_CENTRE);
    // Along one street east of the courier: a and b are on the way, x is express and further out.
    const at = (km: number) => ({ lat: 45.4255, lng: -75.6925 + km * 0.0128 });
    const add = async (from: number, to: number, over: object = {}) => {
      const body = parcel({ proof_required: 'photo', ...over });
      const res = await post('/v1/trips', { ...body, pickup: at(from), dropoff: at(to) }, SENDER);
      expect(res.statusCode).toBe(201);
      const trip = res.json();
      const offer = await courier.next((m) => m.type === 'offer' && m.trip.id === trip.id);
      courier.send({ type: 'offer_response', trip_id: trip.id, accept: true });
      await courier.next((m) => m.type === 'trip' && m.trip.id === trip.id && m.trip.status === 'matched');
      return { id: trip.id as string, trip, offer };
    };
    const step = async (id: string, status: 'arrived' | 'picked_up' | 'completed') => {
      const photo = status === 'arrived' ? {} : { photo_key: await uploadPhoto(id) };
      const r = await post(`/v1/trips/${id}/status`, { status, ...photo }, C.car);
      expect(r.statusCode).toBe(200);
    };
    const names: Record<string, string> = {};
    const run = async () => (await app.live.hub.route(C.car)).map((s) => `${s.kind === 'pickup' ? '+' : '-'}${names[s.trip_id]}`).join(' ');

    const a = await add(0.2, 3, { boxes: 2 });
    names[a.id] = 'a';
    expect(a.trip.parcel).toMatchObject({ boxes: 2, label_code: expect.stringMatching(/^[A-Z]\d[A-Z]\d$/) });
    expect(a.offer.trip.parcel).toMatchObject({ boxes: 2, label_code: a.trip.parcel.label_code });
    const b = await add(0.5, 2);
    names[b.id] = 'b';
    expect(b.offer.batched).toBe(true);
    expect(b.trip.parcel.label_code).not.toBe(a.trip.parcel.label_code);
    expect(await run()).toBe('+a +b -b -a');
    // The courier's app is told the order, and again on reconnect.
    const last = courier.msgs.filter((m) => m.type === 'route').pop()!;
    expect(last.stops.map((s: any) => s.trip_id)).toEqual([a.id, b.id, b.id, a.id]);

    await step(a.id, 'arrived'); await step(a.id, 'picked_up');
    await step(b.id, 'arrived'); await step(b.id, 'picked_up');
    expect(await run()).toBe('-b -a');
    // Customer a's ETA goes through b's drop-off, on their app and on the recipient's page.
    sender.msgs.length = 0;
    courier.send({ type: 'location', ...at(0.5) });
    const loc = await sender.next((m) => m.type === 'driver_location' && m.trip_id === a.id);
    expect(loc.stops_before).toBe(1);
    expect(loc.eta_sec).toBeGreaterThan((await app.live.hub.etaTo(C.car, at(3)))!);
    expect((await track(a.trip.tracking_token)).json()).toMatchObject({ stops_before: 1 });
    expect((await track(b.trip.tracking_token)).json()).toMatchObject({ stops_before: 0 });

    // An express parcel jumps ahead of both; a second express is not added to the same courier.
    const x = await add(1, 4, { is_express: true });
    names[x.id] = 'x';
    expect(await run()).toBe('+x -x -a -b'); // on the way back from the express drop-off (km 4): a (km 3), then b (km 2)
    const second = await post('/v1/trips', { ...parcel({ is_express: true }), pickup: at(1), dropoff: at(2) }, SENDER);
    await app.live.dispatcher.settle();
    expect((await get(`/v1/trips/${second.json().id}`, SENDER)).json().status).toBe('unfulfilled');

    // Reconnecting keeps the same order.
    const again = new WebSocket(`${base.replace('http', 'ws')}/v1/live`, ['transpo.v1', `bearer.${tokens[C.car]}`]);
    open.push(again);
    const hello = await new Feed(again).next((m) => m.type === 'hello');
    expect(hello.route.map((s: any) => `${s.kind}:${names[s.trip_id]}`)).toEqual(['pickup:x', 'dropoff:x', 'dropoff:a', 'dropoff:b']);
  });

  it('a courier with other stops first is not flagged late for a later pickup', async () => {
    const courier = await connect(C.car, RIDEAU_CENTRE);
    const ids: string[] = [];
    for (const km of [0.2, 0.6]) {
      const t = (await post('/v1/trips', { ...parcel(), pickup: { lat: 45.4255, lng: -75.6925 + km * 0.0128 } }, SENDER)).json();
      await courier.next((m) => m.type === 'offer' && m.trip.id === t.id);
      courier.send({ type: 'offer_response', trip_id: t.id, accept: true });
      await courier.next((m) => m.type === 'trip' && m.trip.id === t.id && m.trip.status === 'matched');
      ids.push(t.id);
    }
    await db.query(`UPDATE trips SET transit_started_at = now() - interval '14 minutes' WHERE id = ANY($1)`, [ids]);
    const flagged = (await app.live.checkDelays()).map((x) => x.id).filter((id) => ids.includes(id));
    expect(flagged).toEqual([ids[0]]);
  });

  it('limits the boxes in one delivery to what a vehicle holds, and counts them as room', async () => {
    const bike = await connect(C.bike, RIDEAU_CENTRE);
    const car = await connect(C.car, PARLIAMENT);
    const over = await post('/v1/trips', parcel({ size: 'large', boxes: 3 }), SENDER);
    expect(over.json()).toMatchObject({ error: 'too_many_boxes', max_boxes: 2 });
    await book({ size: 'small', boxes: 5 }); // 5 small boxes: too much for a bicycle
    await car.next((m) => m.type === 'offer');
    expect(bike.offers()).toHaveLength(0);
  });

  it('rotates the tracking link, and old or expired links stop working', async () => {
    const trip = await book({ notify_recipient: false });
    expect(texts).toHaveLength(0);
    expect((await post(`/v1/trips/${trip.id}/tracking-link`, {}, OTHER)).statusCode).toBe(404);
    const fresh = (await post(`/v1/trips/${trip.id}/tracking-link`, {}, SENDER)).json();
    expect((await track(trip.tracking_token)).statusCode).toBe(404);
    expect((await track(fresh.tracking_token)).statusCode).toBe(200);
    expect((await track('not-a-token')).statusCode).toBe(404);

    await db.query(`UPDATE trips SET status = 'cancelled', cancelled_at = now() - interval '3 days' WHERE id = $1`, [trip.id]);
    const gone = await track(fresh.tracking_token);
    expect(gone.statusCode).toBe(410);
    expect(gone.headers['cache-control']).toBe('no-store');
  });
});
