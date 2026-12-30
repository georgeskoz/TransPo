import { logDriverEvent } from './driver-events';
import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import type { MarketSettings, Quote, TariffProfile } from '@transpo/pricing';
import { allPermitsVerified, validateSubmission, type OnboardingSchema } from '@transpo/onboarding';
import type { Repo, JurisdictionLevel } from './repo';
import { bundledSchema } from './schemas';
import { requireDriver, requireRole } from './auth';
import { staffMay } from './staff-access';
import { DocumentError, persistDocuments } from './documents';
import type { ObjectStore } from './storage';
import { maxBoxes, operatorFor, parcelTier } from '@transpo/pricing';
import { MAX_SEATS, MAX_TAXIS_LIMIT, maxTaxis, dispatchAt, scheduleError, schedulingRules, suggestPickup } from '@transpo/dispatch';
import { ParcelBody, needsPin, newLabelCode, newTrackingToken, recipientText, toE164, trackingUrl, type TextSender, SENDER_DECLARATION, pickupContactText } from './parcels';
import { passengerBookedText } from './passenger-texts';
import { randomUUID } from 'node:crypto';
import type { PaymentsService } from './payments/service';
import { BillTo, checkBusinessBooking } from './business';
import { checkPromo } from './promos';
import { MIN_RIDER_RATING_CHOICES } from './ratings';

type Priced =
  | { error: { status: number; body: Record<string, unknown> } }
  | { chain: JurisdictionLevel[]; tariff: TariffProfile; tax: { ids: string[] }; route: { distance_m: number; duration_s: number }; q: Quote; market: MarketSettings };

const point = z.object({ lat: z.number(), lng: z.number() });
const Contact = z.object({ name: z.string().trim().min(1).max(80), phone: z.string().trim().regex(/^\+?[0-9 ()-]{10,20}$/) });
/** Same rider, same pickup and drop-off (within this many metres), still open, booked this recently: likely a double order. */
const DUPLICATE_RADIUS_M = 75;
const DUPLICATE_WINDOW_MIN = 3;
const TRIP_COLUMNS = 'id, service_type, status, total_cents, pickup_address, dropoff_address, stops, requested_at, passengers, scheduled_for, dispatch_at, arrive_by, group_id, group_seq, passenger_name, passenger_phone, has_pet, extra_cargo, pet_size, pet_note';
const PetSize = z.enum(['small', 'medium', 'large']);
const TripBody = z.object({
  service_type: z.enum(['taxi', 'parcel']),
  operator_type: z.enum(['taxi', 'ptc']).default('taxi'),
  conditions: z.array(z.string()).default([]),
  pickup: point,
  dropoff: point,
  pickup_address: z.string().max(300).optional(),
  dropoff_address: z.string().max(300).optional(),
  /** Taxi stops between pickup and drop-off, in order (checked against the market's limit when priced). */
  stops: z.array(point.extend({ address: z.string().max(300).optional() })).max(5).default([]),
  scheduled_for: z.string().datetime({ offset: true }).optional(),
  /** Booked ride, "I want to be there at": the pickup time is worked out from the trip time (suggestPickup). */
  arrive_by: z.string().datetime({ offset: true }).optional(),
  /** Taxi party size. 5 or more is offered only to vehicles with that many seats; the fare doesn't change. */
  passengers: z.number().int().min(1).max(MAX_SEATS).optional(),
  parcel: ParcelBody.optional(),
  /** Several taxis for the same trip (a group needing more than one car): each one is its own trip. */
  taxis: z.number().int().min(1).max(MAX_TAXIS_LIMIT).default(1),
  /**
   * Taxi ordered for someone else: who rides in each taxi (index 0 = taxi 1). null or missing = the
   * rider who orders. The orderer pays and keeps the receipt; the passenger gets texts and the driver calls them.
   */
  passenger_contacts: z.array(Contact.nullable()).max(MAX_TAXIS_LIMIT).default([]),
  /** Taxi: a note for the driver, shown on the offer and the trip. */
  rider_note: z.string().trim().max(200).optional(),
  /** Taxi options: only drivers who accept them (Preferences) are offered the ride. Same fare. */
  has_pet: z.boolean().default(false),
  extra_cargo: z.boolean().default(false),
  /** With has_pet: how big, and what it is in the rider's words. Older apps send neither. */
  pet_size: PetSize.optional(),
  pet_note: z.string().trim().max(80).optional(),
  /** Promo code typed at booking: checked now, the discount is taken at the end of a ride paid in the app. */
  promo_code: z.string().trim().max(40).optional(),
  /** Business account: bill the ride(s) to the company (monthly invoice, no card at booking). */
  bill_to: BillTo.optional(),
  /** Taxi: 'cash' = the rider pays the driver at the end (no saved card, no hold, no in-app tip). Default: card. */
  payment_method: z.enum(['card', 'cash']).optional(),
  /** One per "Confirm" press in the app: the same press sent twice gives back the same trips. */
  client_ref: z.string().min(8).max(64).optional(),
  /** The rider confirmed a second order of the same ride within minutes (duplicate_order otherwise). */
  allow_duplicate: z.boolean().default(false),
}).passthrough();

const NewDriverBody = z.object({
  driver_class: z.enum(['taxi_and_delivery', 'delivery_only']),
  vehicle_type: z.enum(['car', 'suv_van', 'ebike_scooter', 'bicycle']).default('car'),
  /** Vans and 6+ seat vehicles: passenger seats (riders with larger parties are matched on it). */
  passenger_seats: z.number().int().min(1).max(MAX_SEATS).optional(),
});

const SubmissionBody = z.object({
  lat: z.number(), lng: z.number(),
  class: z.enum(['taxi_and_delivery', 'delivery_only']),
  values: z.record(z.unknown()),
});

/** Trips, driver profile, onboarding submissions and admin endpoints used by the apps. */
import type { DriverPhotos } from './driver-photo';

export function registerV2(app: FastifyInstance, deps: { db: pg.Pool; repo: Repo; store: ObjectStore; photos: DriverPhotos; price: (body: unknown) => Promise<Priced>; onTripCreated?: (tripId: string) => void; payments?: PaymentsService | null; texts?: TextSender; requireRiderEmail?: boolean }) {
  const { db, repo } = deps;

  async function schemaFor(lat: number, lng: number, cls: string): Promise<OnboardingSchema | null> {
    const chain = await repo.jurisdictionChain(lat, lng);
    if (!chain.length) return null;
    return (await repo.publishedOnboardingSchema(chain, cls)) ?? bundledSchema(chain.map((c) => c.code), cls);
  }

  // ------------------------------------------------------------------ rider: trips
  app.post('/v1/trips', async (req, reply) => {
    const me = requireRole(req, reply, 'rider');
    if (!me) return reply;
    if (deps.requireRiderEmail) {
      // The app asks for it at sign-up; older accounts are sent back to sign-up to add one.
      const u = (await db.query(`SELECT email_verified_at FROM users WHERE id = $1`, [me.userId])).rows[0];
      if (!u?.email_verified_at) return reply.status(403).send({ error: 'email_required' });
    }
    const r = await createTrip(me.userId, req.body, null);
    return reply.status(r.status).send(r.body);
  });

  /**
   * Books a trip for a rider: by the rider in the app, or by staff on their behalf (`staffBy`, e.g. a
   * phone booking for later). On-demand trips hold the card and go to dispatch now. Booked rides
   * (scheduled_for) are checked against the market's booking window; the card is held and dispatch
   * starts at the lead time before pickup (scheduled.ts), since a card hold doesn't last 30 days.
   */
  async function createTrip(userId: string, raw: unknown, staffBy: string | null): Promise<{ status: number; body: Record<string, any> }> {
    const body = TripBody.parse(raw);
    if (body.service_type === 'parcel' && !body.parcel) return { status: 400, body: { error: 'parcel_details_required' } };
    if (body.parcel && body.parcel.boxes > maxBoxes(body.parcel.size)) return { status: 400, body: { error: 'too_many_boxes', max_boxes: maxBoxes(body.parcel.size) } };
    if ((body.scheduled_for || body.arrive_by) && body.service_type !== 'taxi') return { status: 400, body: { error: 'scheduled_taxi_only' } };
    if ((body.taxis > 1 || body.passenger_contacts.some(Boolean)) && body.service_type !== 'taxi') return { status: 400, body: { error: 'group_taxi_only' } };
    // Deliveries are paid upfront in the app: sender and recipient are often two people, and nobody may be at the door.
    if (body.payment_method === 'cash' && body.service_type !== 'taxi') return { status: 400, body: { error: 'cash_taxi_only' } };
    if (body.passenger_contacts.length > body.taxis) return { status: 400, body: { error: 'too_many_passenger_contacts' } };
    // Double tap: the same "Confirm" press already booked these trips.
    if (body.client_ref) {
      const { rows } = await db.query(`SELECT ${TRIP_COLUMNS} FROM trips WHERE customer_id = $1 AND client_ref = $2 ORDER BY group_seq NULLS FIRST`, [userId, body.client_ref]);
      if (rows.length) return { status: 200, body: withGroup(rows, true) };
    }
    const p = await deps.price(raw);
    if ('error' in p) return { status: p.error.status, body: p.error.body };
    const rulesRaw = (await db.query(`SELECT pickup_rules FROM market_settings WHERE id = $1`, [p.market.id])).rows[0]?.pickup_rules;
    const maxGroup = maxTaxis(rulesRaw);
    if (body.taxis > maxGroup) return { status: 400, body: { error: 'too_many_taxis', max_taxis: maxGroup } };
    let scheduled = body.scheduled_for ? new Date(body.scheduled_for) : null;
    const arriveBy = body.arrive_by && !scheduled ? new Date(body.arrive_by) : null;
    let startAt: Date | null = null;
    if (scheduled || arriveBy) {
      const rules = schedulingRules((await db.query(`SELECT scheduling FROM market_settings WHERE id = $1`, [p.market.id])).rows[0]?.scheduling);
      if (arriveBy) scheduled = suggestPickup(arriveBy, p.route.duration_s, rules);
      const bad = scheduleError(scheduled!, new Date(), rules);
      if (bad) return { status: 400, body: { error: bad, min_ahead_min: rules.min_ahead_min, max_days: rules.max_days } };
      startAt = dispatchAt(scheduled!, rules);
    }
    // The same ride ordered again a moment ago (two taps, or the app retried): ask before sending
    // another car. The rider confirms with allow_duplicate, or orders several taxis in one go.
    // Only for requests from the app (client_ref), which can show the question.
    if (!staffBy && !scheduled && body.client_ref && !body.allow_duplicate) {
      const dup = (await db.query(
        `SELECT id FROM trips
          WHERE customer_id = $1 AND service_type = $2 AND scheduled_for IS NULL
            AND status IN ('requested', 'matched', 'arrived') AND requested_at > now() - make_interval(mins => $7)
            AND ST_DWithin(pickup_point, ST_MakePoint($3, $4)::geography, $8)
            AND ST_DWithin(dropoff_point, ST_MakePoint($5, $6)::geography, $8)
          ORDER BY requested_at DESC LIMIT 1`,
        [userId, body.service_type, body.pickup.lng, body.pickup.lat, body.dropoff.lng, body.dropoff.lat, DUPLICATE_WINDOW_MIN, DUPLICATE_RADIUS_M])).rows[0];
      if (dup) return { status: 409, body: { error: 'duplicate_order', trip_id: dup.id } };
    }
    // Billed to a company: membership, reference rule and monthly limit (every taxi of the order); then no card.
    const biz = body.bill_to ? await checkBusinessBooking(db, userId, body.bill_to, p.q.total_cents * body.taxis) : null;
    if (biz && !biz.ok) return { status: biz.status, body: biz.body };
    const business = biz && biz.ok ? biz : null;
    const cash = !business && body.payment_method === 'cash';
    // Promo code: not on company-account or cash rides (the discount comes off a card charge); on a group order it goes on the first taxi only.
    let promo: { id: string } | null = null;
    if (body.promo_code) {
      if (business) return { status: 409, body: { error: 'promo_not_for_business' } };
      if (cash) return { status: 409, body: { error: 'promo_card_only' } };
      const pc = await checkPromo(db, userId, body.promo_code, body.service_type);
      if (!pc.ok) return { status: pc.status, body: { error: pc.error } };
      promo = pc.promo;
    }
    // With payments on, a booking needs a saved card unless the rider pays the driver in cash (402 no_payment_method otherwise).
    // Deliveries are charged on the parcel Stripe account when there is one, rides on the taxi account.
    // Staff bookings for a rider without a card go ahead: the rider pays in the car.
    const account = deps.payments?.accountFor(body.service_type);
    const card = deps.payments && !business && !cash
      ? (staffBy ? await deps.payments.defaultCard(userId, account).catch(() => null) : await deps.payments.defaultCard(userId, account))
      : null;

    const n = body.taxis;
    const groupId = n > 1 ? randomUUID() : null;
    const client = await db.connect();
    const trips: Record<string, any>[] = [];
    // Texts after commit (and, with payments on, the card hold): parcel recipient, taxi passengers.
    const notify: (() => Promise<void>)[] = [];
    try {
      await client.query('BEGIN');
      for (let i = 0; i < n; i++) {
        const who = body.passenger_contacts[i] ?? null;
        const { rows } = await client.query(
          `INSERT INTO trips (service_type, customer_id, jurisdiction_id, tariff_id, tax_profile_id, pickup_point, dropoff_point,
                              pickup_address, dropoff_address, scheduled_for, quote, distance_m, fare_cents, fees_cents,
                              tax_breakdown, tip_cents, total_cents, platform_fee_cents, operator_type, conditions,
                              market_setting_id, operator_code, passengers, dispatch_at, booked_by, arrive_by, stops,
                              group_id, group_seq, client_ref, passenger_name, passenger_phone,
                              business_account_id, business_reference, payment_method, rider_note, promo_code_id, has_pet, extra_cargo,
                              pet_size, pet_note)
           VALUES ($1, $2, $3, $4, $5, ST_MakePoint($6, $7)::geography, ST_MakePoint($8, $9)::geography,
                   $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29,
                   $30, $31, $32, $33, $34, $35, $36, $37, $38, $39, $40, $41, $42, $43)
           RETURNING ${TRIP_COLUMNS}, business_account_id, business_reference, payment_method`,
          [
            body.service_type, userId, p.chain[0]!.id, p.tariff.id, p.tax.ids[0],
            body.pickup.lng, body.pickup.lat, body.dropoff.lng, body.dropoff.lat,
            body.pickup_address ?? null, body.dropoff_address ?? null, scheduled, p.q, p.route.distance_m,
            p.q.fare_cents, p.q.fees.reduce((a, f) => a + f.amount_cents, 0),
            Object.fromEntries(p.q.taxes.map((t) => [t.code, t.amount_cents])), p.q.tip_cents, p.q.total_cents,
            p.q.driver_payout.platform_fee_cents, body.service_type === 'taxi' ? 'taxi' : body.operator_type, body.conditions,
            p.market.id, operatorFor(p.market, body.service_type)?.code ?? null, body.service_type === 'taxi' ? body.passengers ?? null : null,
            startAt, staffBy, arriveBy,
            JSON.stringify(body.stops.map((x) => ({ lat: x.lat, lng: x.lng, address: x.address ?? null }))),
            groupId, groupId ? i + 1 : null, body.client_ref ?? null, who?.name ?? null, who ? toE164(who.phone) : null,
            business?.account.id ?? null, business?.reference ?? null, business ? 'invoice' : cash ? 'cash' : null,
            body.service_type === 'taxi' ? body.rider_note || null : null,
            i === 0 ? promo?.id ?? null : null,
            body.service_type === 'taxi' && body.has_pet, body.service_type === 'taxi' && body.extra_cargo,
            ...(body.service_type === 'taxi' && body.has_pet ? [body.pet_size ?? null, body.pet_note || null] : [null, null]),
          ],
        );
        trips.push(rows[0]);
      }
      const trip = trips[0]!;
      if (body.parcel) {
        const parcel = body.parcel;
        const tier = parcelTier(parcel);
        const pin = needsPin(parcel.proof_required) ? String(Math.floor(1000 + Math.random() * 9000)) : null;
        const tracking = newTrackingToken();
        const label = newLabelCode();
        const pickupDetails = parcel.pickup_details ? { ...parcel.pickup_details, contact_phone: toE164(parcel.pickup_details.contact_phone) } : null;
        await client.query(
          `INSERT INTO parcels (trip_id, size, weight_kg, is_express, recipient_name, recipient_phone, instructions, pickup_instructions,
                                otp_hash, tier, is_heavy, proof_required, tracking_token_hash, boxes, label_code,
                                pickup_details, dropoff_details, contents, sender_confirmed_at, sender_declaration)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, CASE WHEN $9::text IS NULL THEN NULL ELSE crypt($9, gen_salt('bf')) END, $10, $11, $12, $13, $14, $15,
                   $16, $17, $18, CASE WHEN $18::text IS NULL THEN NULL ELSE now() END, $19)`,
          [trip.id, parcel.size, parcel.weight_kg, parcel.is_express, parcel.recipient_name, parcel.recipient_phone,
            parcel.dropoff_instructions ?? parcel.instructions ?? null, parcel.pickup_instructions ?? null,
            pin, tier.tier, tier.heavy, parcel.proof_required, tracking.hash, parcel.boxes, label,
            pickupDetails, parcel.dropoff_details ?? null, parcel.contents ?? null, parcel.contents ? SENDER_DECLARATION : null],
        );
        if (pin) trip.delivery_pin = pin; // shown once to the sender; also texted to the recipient
        trip.tracking_token = tracking.token;
        trip.tracking_url = trackingUrl(tracking.token);
        trip.parcel = { size: parcel.size, tier: tier.tier, heavy: tier.heavy, upgraded: tier.upgraded, proof_required: parcel.proof_required, boxes: parcel.boxes, label_code: label };
        if (deps.texts && (parcel.notify_recipient || pickupDetails)) {
          const orderer = (await client.query(`SELECT full_name, phone_e164 FROM users WHERE id = $1`, [userId])).rows[0];
          const sender = orderer?.full_name ?? null;
          const texts = deps.texts;
          // Someone else hands the package over: tell them a courier is coming, and the code to write.
          if (pickupDetails && pickupDetails.contact_phone !== orderer?.phone_e164) {
            notify.push(() => texts.send({ to: pickupDetails.contact_phone, body: pickupContactText({ orderer: sender, brand: p.market.brand.name, code: label, boxes: parcel.boxes }) }));
          }
          if (parcel.notify_recipient) notify.push(() => texts.send({ to: toE164(parcel.recipient_phone), body: recipientText({ sender, url: trip.tracking_url, pin: pin ?? undefined, brand: p.market.brand.name }) }));
        }
      }
      if (deps.texts && trips.some((t) => t.passenger_phone)) {
        const orderer = (await client.query(`SELECT full_name FROM users WHERE id = $1`, [userId])).rows[0]?.full_name ?? null;
        const texts = deps.texts;
        for (const t of trips.filter((x) => x.passenger_phone)) {
          // The passenger's live tracking link (driver on the map, car, plate), in the first text.
          const link = newTrackingToken();
          await client.query(`UPDATE trips SET passenger_tracking_hash = $2 WHERE id = $1`, [t.id, link.hash]);
          const url = trackingUrl(link.token);
          notify.push(() => texts.send({ to: t.passenger_phone, body: passengerBookedText({ orderer, brand: p.market.brand.name, pickup: t.pickup_address, scheduled_for: t.scheduled_for, url }) }));
        }
      }
      for (const t of trips) {
        t.estimate = p.q;
        if (business) t.business = { id: business.account.id, name: business.account.name };
      }
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      // The same press arrived twice at the same moment: give back what the first one booked.
      if (body.client_ref && (e as { code?: string }).code === '23505') {
        const { rows } = await db.query(`SELECT ${TRIP_COLUMNS} FROM trips WHERE customer_id = $1 AND client_ref = $2 ORDER BY group_seq NULLS FIRST`, [userId, body.client_ref]);
        if (rows.length) return { status: 200, body: withGroup(rows, true) };
      }
      throw e;
    } finally {
      client.release();
    }

    const cancel = (ids: string[]) => db.query(`UPDATE trips SET status = 'cancelled', cancelled_at = now(), cancelled_by = 'system' WHERE id = ANY($1)`, [ids]);
    // Hold the upfront price on the rider's card before any driver is offered the trip
    // (booked rides: at dispatch time, see scheduled.ts). Several taxis: one hold each; if one is
    // declined the whole order is called off (the holds already made are released).
    const waiting = new Set<string>();
    if (deps.payments && card && !scheduled) {
      for (const t of trips) {
        let pay;
        try {
          pay = await deps.payments.authorizeTrip(t.id, card);
        } catch (e) {
          await callOff(t.id);
          throw e;
        }
        t.payment = pay;
        if (pay.status === 'failed') {
          await callOff(t.id);
          return { status: 402, body: { error: 'payment_declined', trip_id: t.id, ...pay } };
        }
        // 3-D Secure: the app completes it with client_secret, then calls /payment/confirm (which starts dispatch).
        if (pay.status === 'requires_action') waiting.add(t.id);
      }
    }
    for (const send of notify) send().catch((e) => app.log.warn({ err: e, trip: trips[0]!.id }, 'booking text failed'));
    // Booked rides go to dispatch at their lead time (scheduled.ts); on-demand ones now.
    if (!scheduled) for (const t of trips) if (!waiting.has(t.id)) deps.onTripCreated?.(t.id);
    return { status: 201, body: withGroup(trips, false) };

    async function callOff(failedId: string) {
      const ids = trips.map((t) => t.id as string);
      await cancel(ids);
      for (const t of trips) if (t.id !== failedId && t.payment) await deps.payments!.releaseTrip(t.id).catch((e) => app.log.error(e));
    }
  }

  /** The first trip, plus the whole order when it has several taxis (`group.trips`, taxi 1 first). */
  function withGroup(rows: Record<string, any>[], duplicate: boolean) {
    const first: Record<string, any> = { ...rows[0]!, ...(duplicate ? { duplicate: true } : {}) };
    if (rows.length > 1 || first.group_id) first.group = { id: first.group_id, size: rows.length, trips: rows };
    return first;
  }

  // ------------------------------------------------------------------ driver profile
  app.get('/v1/drivers/me', async (req, reply) => {
    const me = await requireDriver(req, reply, db);
    if (!me) return reply;
    const id = me.driverId;
    const { rows } = await db.query(
      `SELECT id, fleet_number, driver_class, taxi_approved AS can_drive_taxi, can_deliver_parcel, active_mode, status, vehicle_type, passenger_seats, accept_cash, min_rider_rating::float AS min_rider_rating, accept_pets, accept_extra_cargo, max_pet_size,
              photo_storage_key
         FROM drivers WHERE id = $1`, [id]);
    if (!rows[0]) return reply.status(404).send({ error: 'driver_not_found' });
    const { photo_storage_key, ...driver } = rows[0];
    return { ...driver, photo_url: await deps.photos.url(photo_storage_key).catch(() => null) };
  });

  /**
   * Driver preferences (Preferences screen): accept cash at drop-off, the lowest customer average
   * they take trips from (null = everyone; customers without a shown average are always offered), and
   * whether they take rides with a pet (and up to what size) or extra cargo.
   */
  app.put('/v1/drivers/me/preferences', async (req, reply) => {
    const me = await requireDriver(req, reply, db);
    if (!me) return reply;
    const body = z.object({
      accept_cash: z.boolean().optional(),
      accept_pets: z.boolean().optional(),
      accept_extra_cargo: z.boolean().optional(),
      max_pet_size: PetSize.optional(),
      min_rider_rating: z.union([z.null(), z.number().refine((n) => (MIN_RIDER_RATING_CHOICES as readonly number[]).includes(n))]).optional(),
    }).parse(req.body);
    const { rows } = await db.query(
      `UPDATE drivers SET accept_cash = COALESCE($2, accept_cash),
              min_rider_rating = CASE WHEN $3 THEN $4::numeric ELSE min_rider_rating END,
              accept_pets = COALESCE($5, accept_pets), accept_extra_cargo = COALESCE($6, accept_extra_cargo),
              max_pet_size = COALESCE($7, max_pet_size)
        WHERE id = $1
       RETURNING accept_cash, min_rider_rating::float AS min_rider_rating, accept_pets, accept_extra_cargo, max_pet_size`,
      [me.driverId, body.accept_cash ?? null, body.min_rider_rating !== undefined, body.min_rider_rating ?? null,
        body.accept_pets ?? null, body.accept_extra_cargo ?? null, body.max_pet_size ?? null]);
    return { ...rows[0], min_rider_rating_choices: MIN_RIDER_RATING_CHOICES };
  });

  /** First step for a new driver: pick a class. The account starts in review and offline. */
  app.post('/v1/drivers', async (req, reply) => {
    const me = requireRole(req, reply, 'driver');
    if (!me) return reply;
    const body = NewDriverBody.parse(req.body);
    if (body.driver_class === 'taxi_and_delivery' && (body.vehicle_type === 'ebike_scooter' || body.vehicle_type === 'bicycle')) {
      return reply.status(400).send({ error: 'taxi_needs_car' });
    }
    // Seats only mean something for cars and vans; a standard car (4) is stored as null.
    const seats = body.vehicle_type === 'car' || body.vehicle_type === 'suv_van' ? body.passenger_seats ?? null : null;
    const { rows } = await db.query(
      `INSERT INTO drivers (user_id, driver_class, vehicle_type, passenger_seats) VALUES ($1, $2, $3, $4) ON CONFLICT (user_id) DO NOTHING
       RETURNING id, fleet_number, driver_class, taxi_approved AS can_drive_taxi, can_deliver_parcel, active_mode, status, vehicle_type, passenger_seats, accept_cash, min_rider_rating::float AS min_rider_rating, accept_pets, accept_extra_cargo, max_pet_size`,
      [me.userId, body.driver_class, body.vehicle_type, seats]);
    return rows[0] ? reply.status(201).send(rows[0]) : reply.status(409).send({ error: 'driver_exists' });
  });

  // ------------------------------------------------------------------ onboarding submission
  // Signed out (or not yet valid) this only validates, for live feedback while filling in the form.
  // A valid submission from a signed-in driver stores each uploaded document as a pending row
  // for the admin queue.
  app.post('/v1/onboarding/submissions', async (req, reply) => {
    const body = SubmissionBody.parse(req.body);
    const schema = await schemaFor(body.lat, body.lng, body.class);
    if (!schema) return reply.status(422).send({ error: 'outside_service_area' });
    const errors = validateSubmission(schema, body.values as never);
    if (errors.length || !req.auth) return { errors, jurisdiction_code: schema.jurisdiction_code };

    const me = await requireDriver(req, reply, db);
    if (!me) return reply;
    const driverId = me.driverId;
    const driver = (await db.query('SELECT driver_class FROM drivers WHERE id = $1', [driverId])).rows[0];
    if (driver.driver_class !== body.class) return reply.status(409).send({ error: 'driver_class_mismatch', driver_class: driver.driver_class });

    const client = await db.connect();
    try {
      await client.query('BEGIN');
      const documents = await persistDocuments(client, deps.store, driverId, schema, body.values as never);
      await client.query('COMMIT');
      return { errors, jurisdiction_code: schema.jurisdiction_code, documents };
    } catch (e) {
      await client.query('ROLLBACK');
      if (e instanceof DocumentError) {
        return { errors: [{ key: e.key, code: e.code }], jurisdiction_code: schema.jurisdiction_code };
      }
      throw e;
    } finally {
      client.release();
    }
  });

  // ------------------------------------------------------------------ admin
  // Every /v1/admin route needs a staff sign-in (see staff_members). Runs after the auth hook.
  app.addHook('preHandler', async (req, reply) => {
    if (!req.url.startsWith('/v1/admin/')) return;
    const me = requireRole(req, reply, 'admin');
    if (!me) return reply;
    // Finance and dispatch staff only reach their part of the portal (staff-access.ts).
    if (!staffMay(me.staffRole, req.method, req.url.split('?')[0]!)) return reply.status(403).send({ error: 'role_not_allowed' });
  });

  /** The tariff in force for each territory, service and period (latest version); edits make a new version (PUT /v1/admin/tariffs/:id). */
  app.get('/v1/admin/tariffs', async () => {
    const { rows } = await db.query(
      `SELECT * FROM (
         SELECT DISTINCT ON (t.jurisdiction_id, t.service_type, t.period)
                t.id, j.code AS jurisdiction_code, t.service_type, t.period, to_char(t.window_start, 'HH24:MI') AS window_start,
                to_char(t.window_end, 'HH24:MI') AS window_end, t.base_fare_cents, t.per_km_cents::float AS per_km_cents,
                t.per_min_wait_cents::float AS per_min_wait_cents, t.min_fare_cents, t.taxes_included,
                t.max_surge_multiplier::float AS max_surge_multiplier, t.multiplier::float AS multiplier, t.version, t.effective_from
           FROM tariff_profiles t JOIN jurisdictions j ON j.id = t.jurisdiction_id
          WHERE t.is_active AND t.effective_from <= now() AND (t.effective_to IS NULL OR t.effective_to > now())
          ORDER BY t.jurisdiction_id, t.service_type, t.period, t.version DESC) x
        ORDER BY jurisdiction_code, service_type, period`);
    return rows;
  });

  app.get('/v1/admin/permits', async (req) => {
    const status = z.object({ status: z.enum(['pending', 'verified', 'rejected', 'expired']).default('pending') }).parse(req.query).status;
    const { rows } = await db.query(
      `SELECT p.id, p.driver_id, u.full_name AS driver_name, j.code AS jurisdiction_code, p.permit_type,
              to_char(p.expires_at, 'YYYY-MM-DD') AS expires_at, p.created_at, p.review_note,
              p.storage_key IS NOT NULL AS has_document, p.document_data->>'content_type' AS content_type
         FROM driver_permits p JOIN drivers d ON d.id = p.driver_id JOIN users u ON u.id = d.user_id
         JOIN jurisdictions j ON j.id = p.jurisdiction_id
        WHERE p.verified_status = $1 ORDER BY p.created_at`, [status]);
    return rows;
  });

  app.post('/v1/admin/permits/:id/verify', async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const body = z.object({
      decision: z.enum(['verified', 'rejected']),
      /** Expiry read off the document by the reviewer (until OCR fills it in). */
      expires_at: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      note: z.string().max(500).optional(),
    }).parse(req.body);
    const { decision } = body;
    const client = await db.connect();
    let permit;
    try {
      await client.query('BEGIN');
      permit = (await client.query(
        `SELECT id, driver_id, jurisdiction_id, permit_type FROM driver_permits WHERE id = $1 AND verified_status = 'pending' FOR UPDATE`,
        [id])).rows[0];
      if (permit && decision === 'verified') {
        // A renewal replaces the document it renews.
        await client.query(
          `UPDATE driver_permits SET verified_status = 'superseded'
            WHERE driver_id = $1 AND jurisdiction_id = $2 AND permit_type = $3 AND verified_status = 'verified'`,
          [permit.driver_id, permit.jurisdiction_id, permit.permit_type]);
      }
      if (permit) {
        permit = (await client.query(
          `UPDATE driver_permits SET verified_status = $2, reviewed_at = now(), review_note = $3, expires_at = COALESCE($4::date, expires_at)
            WHERE id = $1 RETURNING id, driver_id, jurisdiction_id, permit_type, verified_status`,
          [id, decision, body.note ?? null, body.expires_at ?? null])).rows[0];
      }
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
    if (!permit) return reply.status(404).send({ error: 'pending_permit_not_found' });
    await logDriverEvent(db, permit.driver_id, req.auth?.userId, decision === 'verified' ? 'document_verified' : 'document_rejected',
      { permit_type: permit.permit_type, ...(body.expires_at ? { expires_at: body.expires_at } : {}) }, body.note);

    // Unlock taxi once every required document for the driver's taxi form is verified.
    let taxiUnlocked = false;
    const d = (await db.query(`SELECT driver_class FROM drivers WHERE id = $1`, [permit.driver_id])).rows[0];
    if (decision === 'verified' && d?.driver_class === 'taxi_and_delivery') {
      const j = (await db.query(
        `SELECT ST_Y(ST_PointOnSurface(boundary)) AS lat, ST_X(ST_PointOnSurface(boundary)) AS lng FROM jurisdictions WHERE id = $1`,
        [permit.jurisdiction_id])).rows[0];
      const schema = j ? await schemaFor(j.lat, j.lng, 'taxi_and_delivery') : null;
      const permits = (await db.query(
        `SELECT permit_type, verified_status, to_char(expires_at, 'YYYY-MM-DD') AS expires_at FROM driver_permits WHERE driver_id = $1`,
        [permit.driver_id])).rows;
      if (schema && allPermitsVerified(schema, permits)) {
        await db.query(`UPDATE drivers SET taxi_approved = true WHERE id = $1`, [permit.driver_id]);
        taxiUnlocked = true;
      }
    }
    return { id: permit.id, verified_status: permit.verified_status, taxi_unlocked: taxiUnlocked };
  });

  return { createTrip };
}
