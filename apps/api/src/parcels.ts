/**
 * Package delivery: parcel details at booking, proof of delivery (PIN or photo), and the public
 * tracking link the sender shares with the recipient.
 */
import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import { MAX_PARCEL_KG, MAX_PARCEL_UNITS, TRANSPO_BRAND, poweredByLine, type MarketBrand } from '@transpo/pricing';
import { requireDriver, requireRole } from './auth';
import type { ObjectStore } from './storage';
import type { LiveHub } from './live/hub';
import type { Dispatcher } from './live/dispatcher';

export const ProofRequired = z.enum(['pin', 'photo', 'pin_or_photo']);
export type ProofRequired = z.infer<typeof ProofRequired>;

const StopDetails = z.object({
  place: z.enum(['house', 'apartment', 'office', 'hotel', 'other']).optional(),
  /** Apartment, suite, room, buzzer: "204, code 12". */
  unit: z.string().trim().max(120).optional(),
});
export const PickupDetails = StopDetails.extend({
  /** Where the package is handed to the courier. */
  spot: z.enum(['curb', 'door']).default('door'),
  /** Who hands it over, for the courier to call: the sender, or the person on site when it is ordered by the recipient. */
  contact_name: z.string().trim().min(1).max(120),
  contact_phone: z.string().min(7).max(30),
});
export type PickupDetails = z.infer<typeof PickupDetails>;
export const DropoffDetails = StopDetails.extend({ spot: z.enum(['curb', 'door', 'leave']).default('door') });
export type DropoffDetails = z.infer<typeof DropoffDetails>;

/** Parcel part of a booking (POST /v1/trips with service_type 'parcel'). */
export const ParcelBody = z.object({
  size: z.enum(['small', 'medium', 'large']),
  /** All the boxes together. */
  weight_kg: z.number().positive().max(MAX_PARCEL_KG),
  /** Boxes in this delivery, each of `size`. */
  boxes: z.number().int().min(1).max(MAX_PARCEL_UNITS).default(1),
  recipient_name: z.string().trim().min(1).max(120),
  recipient_phone: z.string().min(7).max(30),
  /** Where and how to collect it: "Buzz 204, parcel is with the concierge". */
  pickup_instructions: z.string().max(500).optional(),
  /** Where and how to hand it over: "Side door, leave in the mailbox if no answer". */
  dropoff_instructions: z.string().max(500).optional(),
  /** Older apps send `instructions`; it means drop-off instructions. */
  instructions: z.string().max(500).optional(),
  pickup_details: PickupDetails.optional(),
  dropoff_details: DropoffDetails.optional(),
  /** What is inside, with the sender's declaration that nothing in it is prohibited. Older apps ask later (POST .../parcel/confirm). */
  contents: z.string().trim().min(2).max(200).optional(),
  declared: z.literal(true).optional(),
  is_express: z.boolean().default(false),
  /** PIN: hand to the recipient. Photo: leave at the door. pin_or_photo: PIN if someone answers. */
  proof_required: ProofRequired.default('pin'),
  /** Text the recipient the tracking link (and PIN). On by default. */
  notify_recipient: z.boolean().default(true),
}).refine((p) => !p.contents === !p.declared, { message: 'contents and declared go together', path: ['declared'] });
export type ParcelBody = z.infer<typeof ParcelBody>;

export const needsPin = (p: ProofRequired) => p !== 'photo';

/**
 * Code the customer writes on every box ("K7P4 1/3"): letter, digit, letter, digit, without the ones
 * that look alike by hand (I/1, O/0, S/5, Z/2, B/8, G/6, Q). Two parcels share a code about once in
 * 9,000.
 */
export function newLabelCode(): string {
  const pick = (set: string) => set[randomInt(set.length)]!;
  const letter = () => pick('ACDEFHJKLMNPRTUVWXY'), digit = () => pick('34679');
  return `${letter()}${digit()}${letter()}${digit()}`;
}

// ----------------------------------------------------------------------------- tracking tokens

/** 144-bit random token for the public link. Only its hash is stored. */
export function newTrackingToken(): { token: string; hash: string } {
  const token = randomBytes(18).toString('base64url');
  return { token, hash: hashToken(token) };
}
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

/**
 * Where the texted link points: the tracking page the API serves at /track/<token>
 * (tracking-page.ts). PUBLIC_TRACKING_BASE_URL wins; otherwise https://<API_DOMAIN>/track, the
 * same domain Caddy serves the API on; otherwise this API on localhost (development).
 */
export function trackingBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.PUBLIC_TRACKING_BASE_URL?.trim();
  if (explicit) return explicit.replace(/\/+$/, '');
  const domain = env.API_DOMAIN?.trim().replace(/^https?:\/\//, '').replace(/\/+$/, '');
  if (domain) return `https://${domain}/track`;
  return `http://localhost:${env.PORT || 3000}/track`;
}

/** Production must text a public https link, or recipients get a link that can't open. */
export function checkTrackingBaseUrl(env: NodeJS.ProcessEnv = process.env): void {
  if (env.NODE_ENV !== 'production') return;
  const base = trackingBaseUrl(env);
  let u: URL;
  try { u = new URL(base); } catch { throw new Error(`PUBLIC_TRACKING_BASE_URL is not a valid address: ${base}`); }
  if (u.protocol !== 'https:' || /^(localhost|127\.|0\.0\.0\.0)/.test(u.hostname)) {
    throw new Error(`Set PUBLIC_TRACKING_BASE_URL (or API_DOMAIN) to the public https address in production, e.g. https://api.example.ca/track (got ${base}).`);
  }
}

export function trackingUrl(token: string, base = trackingBaseUrl()) {
  return `${base.replace(/\/$/, '')}/${token}`;
}

/** How long a link keeps working after the delivery ends. */
export const TRACKING_GRACE_MS = 48 * 3600 * 1000;

// ----------------------------------------------------------------------------- recipient texts

export interface TextMessage { to: string; body: string }
export interface TextSender {
  send(m: TextMessage): Promise<void>;
  /** No SMS provider: messages are only written to the server log. */
  logOnly?: boolean;
}

/** Twilio Programmable Messaging; null when not configured. */
export function twilioTextSender(env = process.env, fetchImpl: typeof fetch = fetch): TextSender | null {
  const sid = env.TWILIO_ACCOUNT_SID, token = env.TWILIO_AUTH_TOKEN, from = env.TWILIO_FROM;
  if (!sid || !token || !from) return null;
  return {
    async send(m) {
      const res = await fetchImpl(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
        method: 'POST',
        headers: { authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}`, 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ To: m.to, From: from, Body: m.body }),
      });
      if (!res.ok) throw new Error(`twilio ${res.status}`);
    },
  };
}

export function textSenderFromEnv(env = process.env, log: (msg: string) => void = console.log): TextSender {
  return twilioTextSender(env) ?? { logOnly: true, async send(m) { log(`[sms] ${m.to}: ${m.body}`); } };
}

/**
 * Bilingual, since we don't know the recipient's language. Starts with the market's brand
 * (e.g. "Pro Taxi : ..." in Quebec, "TransPo: ..." elsewhere).
 */
export function recipientText(p: { sender: string | null; url: string; pin?: string; brand?: string }) {
  const brand = p.brand || 'TransPo';
  const who = firstName(p.sender) || brand; // first name only: the text may be forwarded
  const pinFr = p.pin ? ` NIP de livraison : ${p.pin}.` : '';
  const pinEn = p.pin ? ` Delivery PIN: ${p.pin}.` : '';
  return `${brand} : ${who} vous envoie un colis.${pinFr} Suivi : ${p.url}\n${brand}: ${who} is sending you a parcel.${pinEn} Track: ${p.url}`;
}

/** To the person handing the package over, when someone else ordered the pickup: what to expect and the code to write. */
export function pickupContactText(p: { orderer: string | null; brand?: string; code: string; boxes: number }) {
  const brand = p.brand || 'TransPo';
  const who = firstName(p.orderer) || brand;
  const fr = p.boxes === 1 ? 'la boîte' : `chacune des ${p.boxes} boîtes`;
  const en = p.boxes === 1 ? 'the box' : `each of the ${p.boxes} boxes`;
  return `${brand} : ${who} envoie un livreur chercher un colis auprès de vous. Écrivez le code ${p.code} sur ${fr}.\n`
    + `${brand}: ${who} is sending a courier to collect a package from you. Write the code ${p.code} on ${en}.`;
}

/** E.164 for North American numbers typed loosely ("819 555-0100"). Others are passed as typed. */
export function toE164(phone: string): string {
  const d = phone.replace(/\D/g, '');
  if (d.length === 10) return `+1${d}`;
  if (d.length === 11 && d.startsWith('1')) return `+${d}`;
  return phone.trim().startsWith('+') ? `+${d}` : phone.trim();
}

// ----------------------------------------------------------------------------- proof of delivery

export const POD_TYPES: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/heic': 'heic', 'image/webp': 'webp' };
export const MAX_POD_BYTES = 10 * 1024 * 1024;
export const podPrefix = (tripId: string) => `pod/${tripId}/`;
/** Photos taken at the pickup: never accepted as the drop-off photo. */
export const pickupPhotoPrefix = (tripId: string) => `${podPrefix(tripId)}pickup-`;

/**
 * Photos of the parcel are required at the pickup and at every drop-off. PARCEL_PHOTOS=optional lets
 * driver apps from before this rule keep working (they can't take them) until they are updated.
 */
export const parcelPhotosRequired = (env: NodeJS.ProcessEnv = process.env) => env.PARCEL_PHOTOS !== 'optional';

/** Wording of the sender's declaration (UI string `handoverDeclare`). Change it with the text. */
export const SENDER_DECLARATION = '2026-12-23';

export const ProofBody = z.object({
  pin: z.string().regex(/^\d{4}$/).optional(),
  /** Photo of the parcel at the drop-off, from POST /v1/trips/:id/proof-photo/upload-url, after it was PUT there. */
  photo_key: z.string().max(200).optional(),
});

export class ProofError extends Error {
  constructor(public status: number, public code: string) { super(code); }
}

/** The uploaded photo exists and is small enough; else a ProofError. */
async function checkPhoto(store: ObjectStore, key: string) {
  const obj = await store.head(key);
  if (!obj) throw new ProofError(422, 'photo_missing');
  if (obj.size > MAX_POD_BYTES) {
    await store.delete(key);
    throw new ProofError(413, 'file_too_large');
  }
}

/** Records the pickup with the photo of the parcel. Runs inside the transaction that marks the trip picked up. */
export async function recordPickup(client: pg.PoolClient, store: ObjectStore, tripId: string, photoKey: string | undefined) {
  if (photoKey) {
    if (!photoKey.startsWith(pickupPhotoPrefix(tripId))) throw new ProofError(422, 'invalid_photo_key');
    await checkPhoto(store, photoKey);
  } else if (parcelPhotosRequired()) throw new ProofError(400, 'pickup_photo_required');
  await client.query(`UPDATE parcels SET picked_up_at = now(), pickup_photo_key = $2 WHERE trip_id = $1`, [tripId, photoKey ?? null]);
}

/**
 * Checks the courier's proof against what the sender asked for and records it: always a photo of the
 * parcel, plus the recipient's PIN when the sender asked for hand delivery.
 * Runs inside the transaction that marks the trip completed.
 */
export async function recordDelivery(client: pg.PoolClient, store: ObjectStore, tripId: string, proof: z.infer<typeof ProofBody>) {
  const p = (await client.query(
    `SELECT proof_required, otp_hash IS NOT NULL AS has_pin FROM parcels WHERE trip_id = $1 FOR UPDATE`, [tripId])).rows[0];
  if (!p) throw new ProofError(404, 'parcel_not_found');
  const required: ProofRequired = p.proof_required;
  const pin = proof.pin && needsPin(required) && p.has_pin ? proof.pin : undefined;
  const photo = proof.photo_key;

  if (required === 'pin' && !pin) throw new ProofError(400, 'delivery_pin_required');
  if (pin) {
    const ok = await client.query(`SELECT 1 FROM parcels WHERE trip_id = $1 AND otp_hash = crypt($2, otp_hash)`, [tripId, pin]);
    if (!ok.rowCount) throw new ProofError(422, 'wrong_delivery_pin');
  }
  if (photo) {
    if (!photo.startsWith(podPrefix(tripId)) || photo.startsWith(pickupPhotoPrefix(tripId))) throw new ProofError(422, 'invalid_photo_key');
    await checkPhoto(store, photo);
  } else if (!pin || parcelPhotosRequired()) throw new ProofError(400, 'delivery_photo_required');

  // The PIN wins as the method when both are given: it proves the recipient was there.
  const method = pin ? 'pin' as const : 'photo' as const;
  await client.query(
    `UPDATE parcels SET delivered_at = now(), pod_method = $2, pod_storage_key = $3 WHERE trip_id = $1`, [tripId, method, photo ?? null]);
  return method;
}

// ----------------------------------------------------------------------------- routes

export function registerParcels(app: FastifyInstance, deps: { db: pg.Pool; store: ObjectStore; hub: LiveHub; dispatcher: Dispatcher }) {
  const { db, store, hub, dispatcher } = deps;
  const Id = z.object({ id: z.string().uuid() });

  /** Courier: where to PUT the photo of the parcel, at the pickup (arrived) or the drop-off (carrying it). */
  app.post('/v1/trips/:id/proof-photo/upload-url', async (req, reply) => {
    const me = await requireDriver(req, reply, db);
    if (!me) return reply;
    const { id } = Id.parse(req.params);
    const { content_type } = z.object({ content_type: z.string() }).parse(req.body);
    const ext = POD_TYPES[content_type];
    if (!ext) return reply.status(415).send({ error: 'unsupported_type', accepted: Object.keys(POD_TYPES) });
    const row = await dispatcher.trip(id);
    if (!row || row.driver_id !== me.driverId || row.service_type !== 'parcel') return reply.status(404).send({ error: 'trip_not_found' });
    if (row.status !== 'arrived' && row.status !== 'picked_up') return reply.status(409).send({ error: 'not_carrying_parcel', status: row.status });
    const key = `${row.status === 'arrived' ? pickupPhotoPrefix(id) : podPrefix(id)}${randomUUID()}.${ext}`;
    return { storage_key: key, max_bytes: MAX_POD_BYTES, ...(await store.signUpload(key, content_type)) };
  });

  /**
   * Sender: what is in the parcel, and that nothing in it is prohibited, before handing it to the
   * courier. Can be done as soon as a courier is on the way. The courier sees it on their screen.
   */
  app.post('/v1/trips/:id/parcel/confirm', async (req, reply) => {
    const me = requireRole(req, reply, 'rider');
    if (!me) return reply;
    const { id } = Id.parse(req.params);
    const { contents } = z.object({ contents: z.string().trim().min(2).max(200), declared: z.literal(true) }).parse(req.body);
    const row = await dispatcher.trip(id);
    if (!row || row.customer_id !== me.userId || row.service_type !== 'parcel') return reply.status(404).send({ error: 'trip_not_found' });
    const { rowCount } = await db.query(
      `UPDATE parcels p SET contents = $2, sender_confirmed_at = now(), sender_declaration = $3
         FROM trips t WHERE t.id = p.trip_id AND t.id = $1 AND t.status IN ('matched', 'arrived')`, [id, contents, SENDER_DECLARATION]);
    if (!rowCount) return reply.status(409).send({ error: 'trip_changed' });
    const next = (await dispatcher.trip(id))!;
    await dispatcher.refresh(next);
    return dispatcher.riderTrip(next);
  });

  /** Sender (or the courier): the pickup and drop-off confirmations, with short-lived photo links. */
  app.get('/v1/trips/:id/proof', async (req, reply) => {
    const a = req.auth;
    if (!a) return reply.status(401).send({ error: 'unauthenticated' });
    const { id } = Id.parse(req.params);
    const row = await dispatcher.trip(id);
    let allowed = !!row && a.role === 'rider' && row.customer_id === a.userId;
    if (row && !allowed && a.role === 'driver') {
      const d = (await db.query(`SELECT id FROM drivers WHERE user_id = $1`, [a.userId])).rows[0];
      allowed = !!d && row.driver_id === d.id;
    }
    if (!row || !allowed || row.service_type !== 'parcel') return reply.status(404).send({ error: 'trip_not_found' });
    const p = (await db.query(
      `SELECT pod_method, pod_storage_key, pickup_photo_key, delivered_at, picked_up_at FROM parcels WHERE trip_id = $1`, [id])).rows[0];
    if (!p?.picked_up_at && !p?.delivered_at) return reply.status(404).send({ error: 'not_delivered_yet' });
    const photo = p.pod_storage_key ? await store.signDownload(p.pod_storage_key) : null;
    const pickup = p.pickup_photo_key ? await store.signDownload(p.pickup_photo_key) : null;
    return {
      method: p.pod_method, delivered_at: p.delivered_at, picked_up_at: p.picked_up_at,
      photo_url: photo?.url ?? null, photo_expires_at: photo?.expires_at ?? null, pickup_photo_url: pickup?.url ?? null,
    };
  });

  /** Sender: a fresh tracking link. The old one stops working. */
  app.post('/v1/trips/:id/tracking-link', async (req, reply) => {
    const me = requireRole(req, reply, 'rider');
    if (!me) return reply;
    const { id } = Id.parse(req.params);
    const { token, hash } = newTrackingToken();
    const { rowCount } = await db.query(
      `UPDATE parcels p SET tracking_token_hash = $3 FROM trips t
        WHERE p.trip_id = t.id AND t.id = $1 AND t.customer_id = $2`, [id, me.userId, hash]);
    if (!rowCount) return reply.status(404).send({ error: 'trip_not_found' });
    return { tracking_token: token, tracking_url: trackingUrl(token) };
  });

  /**
   * Public tracking page data. No sign-in: whoever has the link sees the status, the drop-off
   * address and, once the parcel is on its way, the courier's position and ETA. The pickup
   * address and the courier's position before pickup stay hidden (they would reveal where the
   * sender is). Links stop working 48 hours after the delivery ends.
   */
  /**
   * Taxi ordered for someone else: the passenger's link (texted at booking). Shows the status, the
   * driver's first name, ID number, car and plate, the driver on the map with the ETA (to the pickup,
   * then to the destination), and the addresses. Nothing about the person who ordered but their first
   * name. Stops working 48 hours after the ride ends.
   */
  async function taxiTracking(token: string, reply: FastifyReply) {
    const r = (await db.query(
      `SELECT t.id, t.status, t.driver_id, t.pickup_address, t.dropoff_address, t.requested_at, t.started_at, t.completed_at, t.cancelled_at,
              ST_Y(t.pickup_point::geometry) AS pickup_lat, ST_X(t.pickup_point::geometry) AS pickup_lng,
              ST_Y(t.dropoff_point::geometry) AS dropoff_lat, ST_X(t.dropoff_point::geometry) AS dropoff_lng,
              t.passenger_name, u.full_name AS orderer_name, m.brand, d.fleet_number,
              (SELECT split_part(btrim(du.full_name), ' ', 1) FROM users du WHERE du.id = d.user_id) AS driver_first_name,
              v.make, v.model, v.colour, v.plate
         FROM trips t JOIN users u ON u.id = t.customer_id
         LEFT JOIN market_settings m ON m.id = t.market_setting_id
         LEFT JOIN drivers d ON d.id = t.driver_id
         LEFT JOIN vehicles v ON v.id = COALESCE(t.vehicle_id, d.current_vehicle_id)
        WHERE t.passenger_tracking_hash = $1`, [hashToken(token)])).rows[0];
    if (!r) return null;
    const ended = r.completed_at ?? r.cancelled_at;
    if (ended && Date.now() - new Date(ended).getTime() > TRACKING_GRACE_MS) return reply.status(410).send({ error: 'tracking_expired' });
    const pickup = { lat: r.pickup_lat, lng: r.pickup_lng };
    const dropoff = { lat: r.dropoff_lat, lng: r.dropoff_lng };
    const aboard = r.status === 'in_progress';
    const onTheWay = !!r.driver_id && ['matched', 'arrived', 'in_progress'].includes(r.status);
    // The map follows where the taxi is heading: the pickup, then the destination.
    const target = aboard ? dropoff : pickup;
    const brand: MarketBrand = { ...TRANSPO_BRAND, ...(r.brand ?? {}) };
    return {
      kind: 'taxi' as const,
      brand: { name: brand.name, logo_url: brand.logo_url, color: brand.color, powered_by_fr: poweredByLine(brand, 'fr'), powered_by_en: poweredByLine(brand, 'en') },
      status: taxiTrackingStatus(r.status),
      trip_status: r.status,
      sender_first_name: firstName(r.orderer_name),
      recipient_first_name: firstName(r.passenger_name),
      pickup_address: r.pickup_address,
      dropoff_address: r.dropoff_address,
      dropoff: target,
      map_target: aboard ? 'dropoff' : 'pickup',
      courier_location: onTheWay ? await hub.location(r.driver_id) : null,
      eta_sec: onTheWay && r.status !== 'arrived' ? await hub.etaTo(r.driver_id, target) : null,
      driver: r.driver_id && r.status !== 'cancelled' && r.status !== 'unfulfilled' ? {
        first_name: r.driver_first_name ?? null, number: r.fleet_number ?? null,
        car: [r.colour, r.make, r.model].filter(Boolean).join(' ') || null, plate: r.plate ?? null,
      } : null,
      proof_method: null,
      needs_pin: false,
      timeline: {
        requested_at: r.requested_at, picked_up_at: r.started_at, delivered_at: r.completed_at,
        cancelled_at: r.status === 'cancelled' || r.status === 'unfulfilled' ? r.cancelled_at ?? null : null,
      },
    };
  }

  app.get('/v1/track/:token', async (req, reply) => {
    const { token } = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{20,64}$/) }).safeParse(req.params).data ?? {};
    reply.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer');
    if (!token) return reply.status(404).send({ error: 'tracking_not_found' });
    const r = (await db.query(
      `SELECT t.id, t.status, t.driver_id, t.dropoff_address, t.requested_at, t.completed_at, t.cancelled_at,
              ST_Y(t.dropoff_point::geometry) AS dropoff_lat, ST_X(t.dropoff_point::geometry) AS dropoff_lng,
              p.tier, p.size, p.is_express, p.recipient_name, p.picked_up_at, p.delivered_at, p.pod_method, p.proof_required,
              u.full_name AS sender_name, m.brand
         FROM parcels p JOIN trips t ON t.id = p.trip_id JOIN users u ON u.id = t.customer_id
         LEFT JOIN market_settings m ON m.id = t.market_setting_id
        WHERE p.tracking_token_hash = $1`, [hashToken(token)])).rows[0];
    if (!r) return (await taxiTracking(token, reply)) ?? reply.status(404).send({ error: 'tracking_not_found' });
    const ended = r.completed_at ?? r.cancelled_at;
    if (ended && Date.now() - new Date(ended).getTime() > TRACKING_GRACE_MS) return reply.status(410).send({ error: 'tracking_expired' });

    const dropoff = { lat: r.dropoff_lat, lng: r.dropoff_lng };
    const enRoute = r.status === 'picked_up' && r.driver_id;
    const courier = enRoute ? await hub.location(r.driver_id) : null;
    // Counted through the other customers' stops that come first.
    const run = enRoute ? await hub.runEta(r.driver_id, r.id) : null;
    const brand: MarketBrand = { ...TRANSPO_BRAND, ...(r.brand ?? {}) };
    return {
      /** The market's name on the page (Pro Taxi in Quebec, with "Powered by TransPo"). */
      brand: {
        name: brand.name, logo_url: brand.logo_url, color: brand.color,
        powered_by_fr: poweredByLine(brand, 'fr'), powered_by_en: poweredByLine(brand, 'en'),
      },
      status: trackingStatus(r.status),
      trip_status: r.status,
      parcel: { size: r.tier ?? r.size, is_express: r.is_express },
      sender_first_name: firstName(r.sender_name),
      recipient_first_name: firstName(r.recipient_name),
      dropoff_address: r.dropoff_address,
      dropoff,
      courier_location: courier,
      eta_sec: run ? run.eta_sec : enRoute ? await hub.etaTo(r.driver_id, dropoff) : null,
      stops_before: run?.stops_before ?? 0,
      proof_method: r.delivered_at ? r.pod_method : null,
      needs_pin: r.proof_required !== 'photo' && !r.delivered_at && !ended,
      timeline: {
        requested_at: r.requested_at, picked_up_at: r.picked_up_at, delivered_at: r.delivered_at,
        cancelled_at: r.status === 'cancelled' ? r.cancelled_at : null,
      },
    };
  });
}

/** Simplified status for the passenger's taxi page (same codes as parcels where they mean the same). */
export function taxiTrackingStatus(s: string): 'finding_courier' | 'courier_assigned' | 'driver_here' | 'on_the_way' | 'delivered' | 'cancelled' | 'not_delivered' {
  switch (s) {
    case 'requested': return 'finding_courier';
    case 'matched': return 'courier_assigned';
    case 'arrived': return 'driver_here';
    case 'in_progress': return 'on_the_way';
    case 'completed': return 'delivered';
    case 'cancelled': return 'cancelled';
    default: return 'not_delivered';
  }
}

/** Simplified status for the public page. */
export function trackingStatus(s: string): 'finding_courier' | 'courier_assigned' | 'on_the_way' | 'delivered' | 'cancelled' | 'not_delivered' {
  switch (s) {
    case 'requested': return 'finding_courier';
    case 'matched': case 'arrived': return 'courier_assigned';
    case 'picked_up': return 'on_the_way';
    case 'completed': return 'delivered';
    case 'cancelled': return 'cancelled';
    default: return 'not_delivered';
  }
}

const firstName = (n: string | null) => (n ? n.trim().split(/\s+/)[0] ?? null : null);
