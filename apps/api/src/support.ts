import type { FastifyInstance } from 'fastify';
import type { ObjectStore } from './storage';
import type pg from 'pg';
import { z } from 'zod';
import { riderRatingSql, summary } from './ratings';

/**
 * Support tools for staff (behind the /v1/admin/ staff check in routes.ts):
 * find a trip by id, phone, email or name; see one trip in full; look up a rider and their trips;
 * list card disputes (chargebacks) waiting for an answer.
 */

const TripQuery = z.object({
  /** Trip id (whole or its first 8+ characters), phone, email or name of the rider or driver. */
  q: z.string().trim().max(100).optional(),
  status: z.enum(['active', 'requested', 'matched', 'arrived', 'in_progress', 'picked_up', 'completed', 'cancelled', 'unfulfilled']).optional(),
  service_type: z.enum(['taxi', 'parcel']).optional(),
  /** Only trips with a card dispute. */
  disputed: z.enum(['1', 'true']).optional(),
  /** Only trips with a refund. */
  refunded: z.enum(['1', 'true']).optional(),
  rider_id: z.string().uuid().optional(),
  driver_id: z.string().uuid().optional(),
  from: z.string().date().optional(),
  to: z.string().date().optional(),
  /** Paging: requested_at of the last row of the previous page. */
  before: z.string().datetime({ offset: true }).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

const ACTIVE = ['requested', 'matched', 'arrived', 'in_progress', 'picked_up'];

/** "613 555-0101", "+1 (613) 555 0101", "6135550101" -> "+16135550101"; null if it isn't a phone number. */
export function phoneQuery(q: string): string | null {
  const digits = q.replace(/[\s().+-]/g, '');
  if (!/^\d{7,15}$/.test(digits)) return null;
  return digits.length === 10 ? `+1${digits}` : `+${digits}`;
}

const TRIP_ROW = `
  SELECT t.id, t.service_type, t.operator_type, t.status, t.requested_at, t.started_at, t.completed_at, t.cancelled_at, t.scheduled_for,
         t.pickup_address, t.dropoff_address, t.total_cents AS estimate_cents, t.charged_cents,
         t.customer_id AS rider_id, ru.full_name AS rider_name, ru.phone_e164 AS rider_phone,
         t.driver_id, du.full_name AS driver_name, du.phone_e164 AS driver_phone, d.fleet_number AS driver_number,
         COALESCE(pay.disputed, false) AS disputed, COALESCE(pay.refunded_cents, 0)::int AS refunded_cents,
         pay.status AS payment_status, cx.reason AS cancel_reason, cx.cancelled_by AS cancel_reason_by,
         t.passenger_name, t.passenger_phone, t.group_id, t.group_seq, t.street_hail, t.payment_method, t.tip_cents
    FROM trips t
    -- A street hail has no customer account.
    LEFT JOIN users ru ON ru.id = t.customer_id
    LEFT JOIN drivers d ON d.id = t.driver_id
    LEFT JOIN users du ON du.id = d.user_id
    LEFT JOIN LATERAL (
      SELECT bool_or(p.disputed) AS disputed, sum(p.refunded_cents) AS refunded_cents,
             (array_agg(p.status ORDER BY p.kind = 'fare' DESC))[1] AS status
        FROM payments p WHERE p.trip_id = t.id
    ) pay ON true
    LEFT JOIN LATERAL (
      SELECT c.reason, c.cancelled_by FROM trip_cancellations c WHERE c.trip_id = t.id AND c.outcome = 'cancelled' ORDER BY c.created_at DESC LIMIT 1
    ) cx ON t.status = 'cancelled'`;

export function registerSupport(app: FastifyInstance, deps: { db: pg.Pool; store: ObjectStore }) {
  const { db, store } = deps;
  const photoUrl = async (key: string | null | undefined) => (key ? (await store.signDownload(key)).url : null);

  app.get('/v1/admin/trips', async (req) => {
    const f = TripQuery.parse(req.query);
    const where: string[] = [];
    const args: unknown[] = [];
    const arg = (v: unknown) => { args.push(v); return `$${args.length}`; };

    if (f.q) {
      const q = f.q;
      const phone = phoneQuery(q);
      // "#07": the driver's ID (fleet / roof-light number). Plain "07" also matches addresses (house numbers).
      if (/^#\d{1,4}$/.test(q)) where.push(`d.fleet_number = ${arg(Number(q.slice(1)))}`);
      else if (/^\d{1,4}$/.test(q)) where.push(`(d.fleet_number = ${arg(Number(q))} OR t.pickup_address ILIKE ${arg(`%${q}%`)} OR t.dropoff_address ILIKE ${arg(`%${q}%`)})`);
      else if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(q)) where.push(`t.id = ${arg(q)}`);
      else if (/^[0-9a-f]{8}(-[0-9a-f]{0,4})?$/i.test(q)) {
        // The start of a trip id, as shown in the apps. All digits could also be a phone number.
        const byId = `t.id::text LIKE ${arg(`${q.toLowerCase()}%`)}`;
        where.push(phone ? `(${byId} OR ru.phone_e164 = ${arg(phone)} OR du.phone_e164 = ${arg(phone)})` : byId);
      } else if (phone) where.push(`(ru.phone_e164 = ${arg(phone)} OR du.phone_e164 = ${arg(phone)})`);
      else if (q.includes('@')) where.push(`(lower(ru.email) = ${arg(q.toLowerCase())} OR lower(du.email) = ${arg(q.toLowerCase())})`);
      else {
        const like = arg(`%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`);
        where.push(`(ru.full_name ILIKE ${like} OR du.full_name ILIKE ${like} OR t.pickup_address ILIKE ${like} OR t.dropoff_address ILIKE ${like})`);
      }
    }
    if (f.status === 'active') where.push(`t.status = ANY(${arg(ACTIVE)})`);
    else if (f.status) where.push(`t.status = ${arg(f.status)}`);
    if (f.service_type) where.push(`t.service_type = ${arg(f.service_type)}`);
    if (f.disputed) where.push(`pay.disputed`);
    if (f.refunded) where.push(`pay.refunded_cents > 0`);
    if (f.rider_id) where.push(`t.customer_id = ${arg(f.rider_id)}`);
    if (f.driver_id) where.push(`t.driver_id = ${arg(f.driver_id)}`);
    // Dates are local (Ottawa/Gatineau share a time zone).
    if (f.from) where.push(`t.requested_at >= (${arg(f.from)}::date::timestamp AT TIME ZONE 'America/Toronto')`);
    if (f.to) where.push(`t.requested_at < ((${arg(f.to)}::date + 1)::timestamp AT TIME ZONE 'America/Toronto')`);
    if (f.before) where.push(`t.requested_at < ${arg(f.before)}`);

    const { rows } = await db.query(
      `${TRIP_ROW} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY t.requested_at DESC LIMIT ${arg(f.limit + 1)}`, args);
    const more = rows.length > f.limit;
    const trips = rows.slice(0, f.limit);
    return { trips, next_before: more ? new Date(trips[trips.length - 1].requested_at).toISOString() : null };
  });

  app.get('/v1/admin/trips/:id', async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const trip = (await db.query(`${TRIP_ROW} WHERE t.id = $1`, [id])).rows[0];
    if (!trip) return reply.status(404).send({ error: 'trip_not_found' });
    const extra = (await db.query(
      `SELECT t.quote, t.final_quote, t.meter, t.distance_m, t.wait_seconds, t.conditions, t.stops, t.destination_changes,
              t.passengers, t.has_pet, t.extra_cargo, t.pet_size, t.pet_note, t.delay_level, t.delay_flagged_at, t.matched_at, t.arrived_at, t.unfulfilled_reason, t.dispatch_diagnosis,
              t.payment_method, t.cash_collected_cents, t.platform_fee_cents,
              ST_Y(t.pickup_point::geometry) AS pickup_lat, ST_X(t.pickup_point::geometry) AS pickup_lng,
              ST_Y(t.dropoff_point::geometry) AS dropoff_lat, ST_X(t.dropoff_point::geometry) AS dropoff_lng,
              v.plate, v.make, v.model,
              p.tier AS parcel_tier, p.recipient_name, p.recipient_phone, p.pickup_details, p.pod_method, p.picked_up_at, p.delivered_at,
              p.contents AS parcel_contents, p.boxes AS parcel_boxes, p.label_code AS parcel_label, p.sender_confirmed_at, p.pickup_photo_key, p.pod_storage_key,
              r.receipt_number,
              (SELECT jsonb_build_object('stars', stars, 'comment', comment, 'reasons', reasons, 'created_at', created_at) FROM trip_ratings WHERE trip_id = t.id) AS rider_rated_driver,
              (SELECT jsonb_build_object('stars', stars, 'comment', comment, 'reasons', reasons, 'created_at', created_at) FROM rider_ratings WHERE trip_id = t.id) AS driver_rated_rider
         FROM trips t
         LEFT JOIN vehicles v ON v.id = t.vehicle_id
         LEFT JOIN parcels p ON p.trip_id = t.id
         LEFT JOIN receipts r ON r.trip_id = t.id
        WHERE t.id = $1`, [id])).rows[0];
    const staffActions = (await db.query(
      `SELECT a.action, a.reason, a.created_at, coalesce(su.full_name, su.email) AS staff_name,
              fu.full_name AS from_driver_name, tu.full_name AS to_driver_name
         FROM trip_staff_actions a
         LEFT JOIN users su ON su.id = a.staff_user_id
         LEFT JOIN drivers fd ON fd.id = a.from_driver_id LEFT JOIN users fu ON fu.id = fd.user_id
         LEFT JOIN drivers td ON td.id = a.to_driver_id LEFT JOIN users tu ON tu.id = td.user_id
        WHERE a.trip_id = $1 ORDER BY a.created_at`, [id])).rows;
    // Rider and driver cancels with their reasons; a driver's cancel may have sent the trip back to dispatch.
    const cancellations = (await db.query(
      `SELECT c.cancelled_by, c.reason, c.note, c.trip_status, c.outcome, c.created_at, c.driver_id, u.full_name AS driver_name
         FROM trip_cancellations c LEFT JOIN drivers d ON d.id = c.driver_id LEFT JOIN users u ON u.id = d.user_id
        WHERE c.trip_id = $1 ORDER BY c.created_at`, [id])).rows;
    // Several taxis in one order: every taxi of it, taxi 1 first.
    const group = trip.group_id ? (await db.query(
      `SELECT t.id, t.group_seq AS seq, t.status, t.passenger_name, d.fleet_number AS driver_number, du.full_name AS driver_name
         FROM trips t LEFT JOIN drivers d ON d.id = t.driver_id LEFT JOIN users du ON du.id = d.user_id
        WHERE t.group_id = $1 ORDER BY t.group_seq`, [trip.group_id])).rows : null;
    const trail = (await db.query(
      `SELECT count(*)::int AS points, min(recorded_at) AS first_at, max(recorded_at) AS last_at FROM trip_locations WHERE trip_id = $1`, [id])).rows[0];
    return {
      ...trip,
      pickup: { lat: extra.pickup_lat, lng: extra.pickup_lng },
      dropoff: { lat: extra.dropoff_lat, lng: extra.dropoff_lng },
      /** Taxi stops between pickup and drop-off, in order. */
      stops: extra.stops ?? [],
      /** Ordered for someone else: who rides (rider_* is the person who ordered and pays). */
      passenger: trip.passenger_name || trip.passenger_phone ? { name: trip.passenger_name, phone: trip.passenger_phone } : null,
      /** Several taxis in one order: all of them (this one included). */
      group,
      /** Rider changed the destination on the way: each change with the new estimate, oldest first. */
      destination_changes: extra.destination_changes ?? [],
      vehicle: extra.plate ? { plate: extra.plate, make: extra.make, model: extra.model } : null,
      parcel: extra.parcel_tier ? { tier: extra.parcel_tier, recipient_name: extra.recipient_name, recipient_phone: extra.recipient_phone,
        /** Who hands the package over. */
        pickup_contact: extra.pickup_details?.contact_name ? { name: extra.pickup_details.contact_name, phone: extra.pickup_details.contact_phone ?? null } : null,
        pod_method: extra.pod_method, picked_up_at: extra.picked_up_at, delivered_at: extra.delivered_at,
        /** The sender's declaration and the two photos (short-lived links), for disputes. */
        boxes: extra.parcel_boxes, label_code: extra.parcel_label, contents: extra.parcel_contents, sender_confirmed_at: extra.sender_confirmed_at,
        pickup_photo_url: await photoUrl(extra.pickup_photo_key), dropoff_photo_url: await photoUrl(extra.pod_storage_key) } : null,
      meter: extra.meter, distance_m: extra.distance_m, wait_seconds: extra.wait_seconds,
      estimate: extra.quote, final: extra.final_quote, conditions: extra.conditions,
      receipt_number: extra.receipt_number ?? null,
      /** Party size, late-driver flag (0-2, kept after the trip) and pickup times. */
      pickup_timing: { passengers: extra.passengers, has_pet: extra.has_pet, extra_cargo: extra.extra_cargo, pet_size: extra.pet_size, pet_note: extra.pet_note, delay_level: extra.delay_level, delay_flagged_at: extra.delay_flagged_at, matched_at: extra.matched_at, arrived_at: extra.arrived_at },
      /** Ratings of this trip both ways, when given. */
      ratings: { of_driver: extra.rider_rated_driver ?? null, of_rider: extra.driver_rated_rider ?? null },
      trail,
      staff_actions: staffActions,
      cancellations,
      /** "No driver available": why, and each online driver the dispatcher checked (null for older trips). */
      /** Paid in cash to the driver: what they collected, and TransPo's fee they owe. */
      cash: extra.payment_method === 'cash' && trip.status === 'completed' ? { collected_cents: extra.cash_collected_cents, fee_owed_cents: extra.platform_fee_cents } : null,
      no_driver: extra.unfulfilled_reason ? { reason: extra.unfulfilled_reason, diagnosis: extra.dispatch_diagnosis ?? null } : null,
    };
  });

  /**
   * Riders and delivery clients. With q: look one up by phone (as typed), email, name or id (drivers and
   * staff included). Without q: the list of customers, newest activity first. service=taxi keeps people
   * who took a taxi ride, service=parcel people who sent a parcel (someone who did both is in both).
   */
  app.get('/v1/admin/riders', async (req) => {
    const { q, service } = z.object({
      q: z.string().trim().min(2).max(100).optional().or(z.literal('').transform(() => undefined)),
      service: z.enum(['taxi', 'parcel']).optional(),
    }).parse(req.query);
    const args: unknown[] = [];
    let cond = 'TRUE';
    if (q) {
      const phone = phoneQuery(q);
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(q)) { args.push(q); cond = 'u.id = $1'; }
      else if (phone) { args.push(phone); cond = 'u.phone_e164 = $1'; }
      else if (q.includes('@')) { args.push(q.toLowerCase()); cond = 'lower(u.email) = $1'; }
      else { args.push(`%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`); cond = 'u.full_name ILIKE $1'; }
    }
    // The plain list shows customers: anyone with a trip, plus accounts that are neither a driver nor staff.
    const having = [
      q ? null : '(count(t.*) > 0 OR (d.id IS NULL AND s.staff_role IS NULL))',
      service === 'taxi' ? `count(t.*) FILTER (WHERE t.service_type = 'taxi') > 0` : null,
      service === 'parcel' ? `count(t.*) FILTER (WHERE t.service_type = 'parcel') > 0` : null,
    ].filter(Boolean);
    const { rows } = await db.query(
      `SELECT u.id, u.full_name, u.phone_e164 AS phone, u.email, u.locale, u.created_at, u.disabled_at, u.deleted_at,
              d.id AS driver_id, s.staff_role,
              count(t.*)::int AS trips, max(t.requested_at) AS last_trip_at,
              count(t.*) FILTER (WHERE t.service_type = 'taxi')::int AS taxi_trips,
              count(t.*) FILTER (WHERE t.service_type = 'parcel')::int AS parcel_trips,
              COALESCE(sum(t.charged_cents), 0)::int AS charged_cents,
              count(t.*) FILTER (WHERE t.status = 'cancelled')::int AS cancelled,
              ${riderRatingSql('u.id')} AS rating
         FROM users u
         LEFT JOIN drivers d ON d.user_id = u.id
         LEFT JOIN staff_members s ON s.user_id = u.id
         LEFT JOIN trips t ON t.customer_id = u.id
        WHERE ${cond}${q ? '' : ' AND u.deleted_at IS NULL'}
        GROUP BY u.id, d.id, s.staff_role
        ${having.length ? `HAVING ${having.join(' AND ')}` : ''}
        ORDER BY max(t.requested_at) DESC NULLS LAST, u.created_at DESC LIMIT ${q ? 50 : 500}`, args);
    // Their rating as a customer (given by drivers), with the low-rating flag.
    return rows.map((r) => ({ ...r, rating: summary(r.rating) }));
  });

  /** Card disputes (chargebacks): Stripe gives a few days to answer with evidence. */
  app.get('/v1/admin/disputes', async () => {
    const { rows } = await db.query(
      `${TRIP_ROW} WHERE pay.disputed ORDER BY t.requested_at DESC LIMIT 200`);
    return rows;
  });
}
