import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import { isAdminStaff, requireAuth, requireRole } from './auth';
import { logChange } from './markets';

/**
 * Ratings both ways, once per finished trip, 1 to 5 stars with an optional comment, within 14 days:
 *   POST /v1/trips/:id/rating   rider session: the rider rates the driver (trip_ratings)
 *                               driver session: the driver or courier rates the customer (rider_ratings)
 *   GET  /v1/me/rating          the caller's own average as a rider or as a driver
 *   GET  /v1/admin/ratings      staff: drivers and customers with a low average, and recent ratings under 5 stars
 *   GET  /v1/rating-reasons     the reasons the caller can choose from under 5 stars (rider: about the driver; driver: about the customer)
 *   GET  /v1/admin/rating-reasons          staff: both lists
 *   PUT  /v1/admin/rating-reasons/:rated   admins: replace one list (driver or customer): add, rename, remove, reorder
 *
 * Who sees what: a driver sees the customer's average on the offer and the trip; a customer sees the driver's
 * average on their own trip; each sees their own. A customer's rating is never shown to other customers, and
 * comments are only for staff. An average is shown once there are SHOW_AFTER ratings ("new" before that).
 * A low average is flagged for staff to look at: nobody is blocked automatically.
 */
export const RATING_RULES = {
  /** Ratings needed before an average is shown to anyone but staff. */
  showAfter: 3,
  /** The average is taken on this many most recent ratings, so people can recover. */
  window: 50,
  /** Flagged for staff below this average... */
  lowAverage: 4.0,
  /** ...once they have at least this many ratings. */
  lowMinCount: 5,
} as const;

/** Minimum customer average a driver may ask for (Preferences); null = everyone. */
export const MIN_RIDER_RATING_CHOICES = [4.0, 4.3, 4.5, 4.7] as const;

export interface RatingSummary { average: number | null; count: number; low: boolean }

/** SQL expression (jsonb {average, count}) for a driver's rating; `driverId` is a SQL expression. */
export const driverRatingSql = (driverId: string) =>
  `(SELECT jsonb_build_object('average', round(avg(stars)::numeric, 2), 'count', (SELECT count(*) FROM trip_ratings WHERE driver_id = ${driverId}))
      FROM (SELECT stars FROM trip_ratings WHERE driver_id = ${driverId} ORDER BY created_at DESC LIMIT ${RATING_RULES.window}) w)`;
/** SQL expression (jsonb {average, count}) for a customer's rating; `riderId` is a SQL expression. */
export const riderRatingSql = (riderId: string) =>
  `(SELECT jsonb_build_object('average', round(avg(stars)::numeric, 2), 'count', (SELECT count(*) FROM rider_ratings WHERE rider_id = ${riderId}))
      FROM (SELECT stars FROM rider_ratings WHERE rider_id = ${riderId} ORDER BY created_at DESC LIMIT ${RATING_RULES.window}) w)`;

/** Staff view: the full average and the low flag. */
export function summary(raw: { average: number | string | null; count: number | string } | null | undefined): RatingSummary {
  const count = Number(raw?.count ?? 0);
  const average = raw?.average == null || count === 0 ? null : Math.round(Number(raw.average) * 100) / 100;
  return { average, count, low: average != null && count >= RATING_RULES.lowMinCount && average < RATING_RULES.lowAverage };
}

/** What another person sees: one decimal, only after SHOW_AFTER ratings (null = "new"). */
export function publicRating(raw: { average: number | string | null; count: number | string } | null | undefined): { average: number | null; count: number } {
  const s = summary(raw);
  return { average: s.count >= RATING_RULES.showAfter && s.average != null ? Math.round(s.average * 10) / 10 : null, count: s.count };
}

const Body = z.object({
  stars: z.number().int().min(1).max(5), comment: z.string().trim().max(500).optional(),
  /** Ids from GET /v1/rating-reasons; kept only under 5 stars. */
  reasons: z.array(z.string().uuid()).max(50).optional(),
});
export const RATING_DAYS = 14;

export const MAX_RATING_REASONS = 12;
const Label = z.string().trim().min(1).max(60);
const ReasonsBody = z.object({ reasons: z.array(z.object({ id: z.string().uuid().optional(), fr: Label, en: Label })).max(MAX_RATING_REASONS) });
const Rated = z.enum(['driver', 'customer']);
/** Which recent ratings staff want to see: every one under 5 stars, 1-2 stars or 3-4 stars. */
const STAR_RANGES = { all: [1, 4], low: [1, 2], mid: [3, 4] } as const;

export function registerRatings(app: FastifyInstance, deps: { db: pg.Pool }) {
  const { db } = deps;

  app.post('/v1/trips/:id/rating', async (req, reply) => {
    const me = requireAuth(req, reply);
    if (!me) return reply;
    if (me.role !== 'rider' && me.role !== 'driver') return reply.status(403).send({ error: 'wrong_app', detail: 'This needs a rider or driver sign-in.' });
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const b = Body.safeParse(req.body ?? {});
    if (!b.success) return reply.status(400).send({ error: 'invalid_rating' });

    const t = me.role === 'rider'
      ? (await db.query(`SELECT status, driver_id, customer_id, completed_at FROM trips WHERE id = $1 AND customer_id = $2`, [id, me.userId])).rows[0]
      : (await db.query(
          `SELECT t.status, t.driver_id, t.customer_id, t.completed_at FROM trips t JOIN drivers d ON d.id = t.driver_id
            WHERE t.id = $1 AND d.user_id = $2`, [id, me.userId])).rows[0];
    if (!t) return reply.status(404).send({ error: 'trip_not_found' });
    if (t.status !== 'completed' || !t.driver_id) return reply.status(409).send({ error: 'trip_not_completed' });
    if (Date.now() - new Date(t.completed_at).getTime() > RATING_DAYS * 86_400_000) return reply.status(409).send({ error: 'rating_too_late' });

    const table = me.role === 'rider' ? 'trip_ratings' : 'rider_ratings';
    const row = (await db.query(
      // The reasons' wording is copied; an id that isn't one of this side's reasons is ignored.
      `INSERT INTO ${table} (trip_id, rider_id, driver_id, stars, comment, reasons) VALUES ($1, $2, $3, $4, $5,
         (SELECT COALESCE(jsonb_agg(jsonb_build_object('fr', label_fr, 'en', label_en) ORDER BY position, created_at), '[]')
            FROM rating_reasons WHERE rated = $6 AND id = ANY($7::uuid[])))
       ON CONFLICT (trip_id) DO NOTHING RETURNING trip_id, stars, comment, reasons, created_at`,
      [id, t.customer_id, t.driver_id, b.data.stars, b.data.comment || null, me.role === 'rider' ? 'driver' : 'customer',
        b.data.stars < 5 ? b.data.reasons ?? [] : []])).rows[0];
    if (!row) return reply.status(409).send({ error: 'already_rated' });
    return reply.status(201).send(row);
  });

  const activeReasons = async (q: pg.Pool | pg.PoolClient, rated: z.infer<typeof Rated>) =>
    (await q.query(`SELECT id, label_fr AS fr, label_en AS en FROM rating_reasons WHERE rated = $1 AND active ORDER BY position, created_at`, [rated])).rows as { id: string; fr: string; en: string }[];

  app.get('/v1/rating-reasons', async (req, reply) => {
    const me = requireAuth(req, reply);
    if (!me) return reply;
    if (me.role !== 'rider' && me.role !== 'driver') return reply.status(403).send({ error: 'wrong_app' });
    return { reasons: await activeReasons(db, me.role === 'rider' ? 'driver' : 'customer') };
  });

  app.get('/v1/admin/rating-reasons', async (req, reply) => {
    if (!requireRole(req, reply, 'admin')) return reply;
    const [driver, customer] = await Promise.all([activeReasons(db, 'driver'), activeReasons(db, 'customer')]);
    return { driver, customer, max: MAX_RATING_REASONS };
  });

  /** The whole list in its new order. A reason without an id is new; one left out is removed. Past ratings keep their wording. */
  app.put('/v1/admin/rating-reasons/:rated', async (req, reply) => {
    const me = requireRole(req, reply, 'admin');
    if (!me) return reply;
    if (!isAdminStaff(me)) return reply.status(403).send({ error: 'settings_admin_only' });
    const rated = Rated.safeParse((req.params as { rated: string }).rated);
    const b = ReasonsBody.safeParse(req.body ?? {});
    if (!rated.success || !b.success) return reply.status(400).send({ error: 'invalid_rating_reasons' });
    const list = b.data.reasons;
    const ids = list.flatMap((x) => (x.id ? [x.id] : []));
    if (new Set(ids).size !== ids.length) return reply.status(400).send({ error: 'invalid_rating_reasons' });
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      // One edit of a list at a time.
      await client.query(`SELECT pg_advisory_xact_lock(hashtext('rating_reasons'))`);
      const known = (await client.query(`SELECT count(*)::int AS n FROM rating_reasons WHERE rated = $1 AND id = ANY($2)`, [rated.data, ids])).rows[0].n;
      if (known !== ids.length) { await client.query('ROLLBACK'); return reply.status(400).send({ error: 'invalid_rating_reasons' }); }
      const before = await activeReasons(client, rated.data);
      await client.query(`UPDATE rating_reasons SET active = FALSE WHERE rated = $1 AND active AND NOT (id = ANY($2))`, [rated.data, ids]);
      for (const [i, x] of list.entries()) {
        if (x.id) await client.query(`UPDATE rating_reasons SET label_fr = $2, label_en = $3, position = $4, active = TRUE WHERE id = $1`, [x.id, x.fr, x.en, i]);
        else await client.query(`INSERT INTO rating_reasons (rated, label_fr, label_en, position) VALUES ($1, $2, $3, $4)`, [rated.data, x.fr, x.en, i]);
      }
      const after = await activeReasons(client, rated.data);
      const words = (l: typeof after) => l.map(({ fr, en }) => ({ fr, en }));
      if (JSON.stringify(before) !== JSON.stringify(after)) await logChange(client, me.userId, 'rating_reasons', rated.data, words(before), words(after));
      await client.query('COMMIT');
      return { reasons: after };
    } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
  });

  /** The caller's own average: as a customer in the rider app, as a driver in the driver app. */
  app.get('/v1/me/rating', async (req, reply) => {
    const me = requireAuth(req, reply);
    if (!me) return reply;
    if (me.role === 'rider') {
      return publicRating((await db.query(`SELECT ${riderRatingSql('$1::uuid')} AS r`, [me.userId])).rows[0].r);
    }
    if (me.role === 'driver') {
      const d = (await db.query(`SELECT id FROM drivers WHERE user_id = $1`, [me.userId])).rows[0];
      if (!d) return { average: null, count: 0 };
      return publicRating((await db.query(`SELECT ${driverRatingSql('$1::uuid')} AS r`, [d.id])).rows[0].r);
    }
    return reply.status(403).send({ error: 'wrong_app' });
  });

  /**
   * Staff: who needs a look. Drivers and customers whose average (last 50 ratings) is under 4.0 with at least
   * 5 ratings, worst first, and the ratings under 5 stars of the last 30 days both ways, with reasons and
   * comments. ?stars=low (1-2) or mid (3-4) narrows the recent ones.
   */
  app.get('/v1/admin/ratings', async (req) => {
    const { stars } = z.object({ stars: z.enum(['all', 'low', 'mid']).default('all') }).parse(req.query);
    const [min, max] = STAR_RANGES[stars];
    const W = RATING_RULES.window;
    const low = `HAVING count(*) >= ${RATING_RULES.lowMinCount} AND avg(stars) < ${RATING_RULES.lowAverage}`;
    const [drivers, riders, recent] = await Promise.all([
      db.query(
        `SELECT x.driver_id AS id, u.full_name, u.phone_e164 AS phone, dr.status, round(avg(x.stars)::numeric, 2)::float AS average, count(*)::int AS window_count,
                (SELECT count(*) FROM trip_ratings WHERE driver_id = x.driver_id)::int AS count,
                count(*) FILTER (WHERE x.stars <= 2)::int AS low_count
           FROM (SELECT driver_id, stars, row_number() OVER (PARTITION BY driver_id ORDER BY created_at DESC) AS n FROM trip_ratings) x
           JOIN drivers dr ON dr.id = x.driver_id JOIN users u ON u.id = dr.user_id
          WHERE x.n <= ${W} AND dr.deleted_at IS NULL
          GROUP BY x.driver_id, u.id, dr.status ${low} ORDER BY avg(x.stars), count(*) DESC LIMIT 100`),
      db.query(
        `SELECT x.rider_id AS id, u.full_name, u.phone_e164 AS phone, u.disabled_at, round(avg(x.stars)::numeric, 2)::float AS average, count(*)::int AS window_count,
                (SELECT count(*) FROM rider_ratings WHERE rider_id = x.rider_id)::int AS count,
                count(*) FILTER (WHERE x.stars <= 2)::int AS low_count
           FROM (SELECT rider_id, stars, row_number() OVER (PARTITION BY rider_id ORDER BY created_at DESC) AS n FROM rider_ratings) x
           JOIN users u ON u.id = x.rider_id
          WHERE x.n <= ${W} AND u.deleted_at IS NULL
          GROUP BY x.rider_id, u.id ${low} ORDER BY avg(x.stars), count(*) DESC LIMIT 100`),
      db.query(
        `SELECT * FROM (
           SELECT 'driver'::text AS rated, r.trip_id, r.stars, r.comment, r.reasons, r.created_at, r.driver_id, r.rider_id,
                  du.full_name AS driver_name, ru.full_name AS rider_name
             FROM trip_ratings r JOIN drivers d ON d.id = r.driver_id JOIN users du ON du.id = d.user_id JOIN users ru ON ru.id = r.rider_id
            WHERE r.stars BETWEEN $1 AND $2 AND r.created_at > now() - interval '30 days'
           UNION ALL
           SELECT 'rider', r.trip_id, r.stars, r.comment, r.reasons, r.created_at, r.driver_id, r.rider_id, du.full_name, ru.full_name
             FROM rider_ratings r JOIN drivers d ON d.id = r.driver_id JOIN users du ON du.id = d.user_id JOIN users ru ON ru.id = r.rider_id
            WHERE r.stars BETWEEN $1 AND $2 AND r.created_at > now() - interval '30 days') z
          ORDER BY created_at DESC LIMIT 200`, [min, max]),
    ]);
    return { rules: RATING_RULES, drivers: drivers.rows, riders: riders.rows, recent: recent.rows };
  });
}

