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
import { parcelTier } from '@transpo/pricing';
import { MAX_SEATS } from '@transpo/dispatch';
import { ParcelBody, needsPin, newTrackingToken, recipientText, toE164, trackingUrl, type TextSender } from './parcels';
import type { PaymentsService } from './payments/service';

type Priced =
  | { error: { status: number; body: Record<string, unknown> } }
  | { chain: JurisdictionLevel[]; tariff: TariffProfile; tax: { ids: string[] }; route: { distance_m: number; duration_s: number }; q: Quote; market: MarketSettings };

const point = z.object({ lat: z.number(), lng: z.number() });
const TripBody = z.object({
  service_type: z.enum(['taxi', 'parcel']),
  operator_type: z.enum(['taxi', 'ptc']).default('taxi'),
  conditions: z.array(z.string()).default([]),
  pickup: point,
  dropoff: point,
  pickup_address: z.string().max(300).optional(),
  dropoff_address: z.string().max(300).optional(),
  scheduled_for: z.string().datetime().optional(),
  /** Taxi party size. 5 or more is offered only to vehicles with that many seats; the fare doesn't change. */
  passengers: z.number().int().min(1).max(MAX_SEATS).optional(),
  parcel: ParcelBody.optional(),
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
export function registerV2(app: FastifyInstance, deps: { db: pg.Pool; repo: Repo; store: ObjectStore; price: (body: unknown) => Promise<Priced>; onTripCreated?: (tripId: string) => void; payments?: PaymentsService | null; texts?: TextSender; requireRiderEmail?: boolean }) {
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
    const userId = me.userId;
    if (deps.requireRiderEmail) {
      // The app asks for it at sign-up; older accounts are sent back to sign-up to add one.
      const u = (await db.query(`SELECT email_verified_at FROM users WHERE id = $1`, [userId])).rows[0];
      if (!u?.email_verified_at) return reply.status(403).send({ error: 'email_required' });
    }
    const body = TripBody.parse(req.body);
    if (body.service_type === 'parcel' && !body.parcel) return reply.status(400).send({ error: 'parcel_details_required' });
    const p = await deps.price(req.body);
    if ('error' in p) return reply.status(p.error.status).send(p.error.body);
    // With payments on, a booking needs a saved card (402 no_payment_method otherwise).
    // Deliveries are charged on the parcel Stripe account when there is one, rides on the taxi account.
    const card = deps.payments ? await deps.payments.defaultCard(userId, deps.payments.accountFor(body.service_type)) : null;

    const client = await db.connect();
    let trip: Record<string, any>;
    // Text the recipient once the booking stands (after commit and, with payments on, the card hold).
    let notify: (() => Promise<void>) | null = null;
    try {
      await client.query('BEGIN');
      const { rows } = await client.query(
        `INSERT INTO trips (service_type, customer_id, jurisdiction_id, tariff_id, tax_profile_id, pickup_point, dropoff_point,
                            pickup_address, dropoff_address, scheduled_for, quote, distance_m, fare_cents, fees_cents,
                            tax_breakdown, tip_cents, total_cents, platform_fee_cents, operator_type, conditions,
                            market_setting_id, operator_code, passengers)
         VALUES ($1, $2, $3, $4, $5, ST_MakePoint($6, $7)::geography, ST_MakePoint($8, $9)::geography,
                 $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25)
         RETURNING id, service_type, status, total_cents, pickup_address, dropoff_address, requested_at, passengers`,
        [
          body.service_type, userId, p.chain[0]!.id, p.tariff.id, p.tax.ids[0],
          body.pickup.lng, body.pickup.lat, body.dropoff.lng, body.dropoff.lat,
          body.pickup_address ?? null, body.dropoff_address ?? null, body.scheduled_for ?? null, p.q, p.route.distance_m,
          p.q.fare_cents, p.q.fees.reduce((a, f) => a + f.amount_cents, 0),
          Object.fromEntries(p.q.taxes.map((t) => [t.code, t.amount_cents])), p.q.tip_cents, p.q.total_cents,
          p.q.driver_payout.platform_fee_cents, body.service_type === 'taxi' ? 'taxi' : body.operator_type, body.conditions,
          p.market.id, p.market.operator?.code ?? null, body.service_type === 'taxi' ? body.passengers ?? null : null,
        ],
      );
      trip = rows[0];
      if (body.parcel) {
        const parcel = body.parcel;
        const tier = parcelTier(parcel);
        const pin = needsPin(parcel.proof_required) ? String(Math.floor(1000 + Math.random() * 9000)) : null;
        const tracking = newTrackingToken();
        await client.query(
          `INSERT INTO parcels (trip_id, size, weight_kg, is_express, recipient_name, recipient_phone, instructions, pickup_instructions,
                                otp_hash, tier, is_heavy, proof_required, tracking_token_hash)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, CASE WHEN $9::text IS NULL THEN NULL ELSE crypt($9, gen_salt('bf')) END, $10, $11, $12, $13)`,
          [trip.id, parcel.size, parcel.weight_kg, parcel.is_express, parcel.recipient_name, parcel.recipient_phone,
            parcel.dropoff_instructions ?? parcel.instructions ?? null, parcel.pickup_instructions ?? null,
            pin, tier.tier, tier.heavy, parcel.proof_required, tracking.hash],
        );
        if (pin) trip.delivery_pin = pin; // shown once to the sender; also texted to the recipient
        trip.tracking_token = tracking.token;
        trip.tracking_url = trackingUrl(tracking.token);
        trip.parcel = { size: parcel.size, tier: tier.tier, heavy: tier.heavy, upgraded: tier.upgraded, proof_required: parcel.proof_required };
        if (parcel.notify_recipient && deps.texts) {
          const sender = (await client.query(`SELECT full_name FROM users WHERE id = $1`, [userId])).rows[0]?.full_name ?? null;
          const texts = deps.texts;
          notify = () => texts.send({ to: toE164(parcel.recipient_phone), body: recipientText({ sender, url: trip.tracking_url, pin: pin ?? undefined, brand: p.market.brand.name }) });
        }
      }
      trip.estimate = p.q;
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }

    // Hold the upfront price on the rider's card before any driver is offered the trip.
    if (deps.payments && card) {
      let pay;
      try {
        pay = await deps.payments.authorizeTrip(trip.id, card);
      } catch (e) {
        await db.query(`UPDATE trips SET status = 'cancelled', cancelled_at = now(), cancelled_by = 'system' WHERE id = $1`, [trip.id]);
        throw e;
      }
      trip.payment = pay;
      if (pay.status === 'failed') {
        await db.query(`UPDATE trips SET status = 'cancelled', cancelled_at = now(), cancelled_by = 'system' WHERE id = $1`, [trip.id]);
        return reply.status(402).send({ error: 'payment_declined', trip_id: trip.id, ...pay });
      }
      // 3-D Secure: the app completes it with client_secret, then calls /payment/confirm.
      if (pay.status === 'requires_action') return reply.status(201).send(trip);
    }
    notify?.().catch((e) => app.log.warn({ err: e, trip: trip.id }, 'recipient text failed'));
    // Scheduled trips are dispatched later by a scheduler (not built yet); on-demand ones now.
    if (!body.scheduled_for) deps.onTripCreated?.(trip.id);
    return reply.status(201).send(trip);
  });

  // ------------------------------------------------------------------ driver profile
  app.get('/v1/drivers/me', async (req, reply) => {
    const me = await requireDriver(req, reply, db);
    if (!me) return reply;
    const id = me.driverId;
    const { rows } = await db.query(
      `SELECT id, fleet_number, driver_class, taxi_approved AS can_drive_taxi, can_deliver_parcel, active_mode, status, vehicle_type, passenger_seats
         FROM drivers WHERE id = $1`, [id]);
    return rows[0] ?? reply.status(404).send({ error: 'driver_not_found' });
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
       RETURNING id, fleet_number, driver_class, taxi_approved AS can_drive_taxi, can_deliver_parcel, active_mode, status, vehicle_type, passenger_seats`,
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
}
