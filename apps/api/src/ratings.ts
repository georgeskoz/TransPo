import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import { requireRole } from './auth';

/**
 *   POST /v1/trips/:id/rating   { stars: 1..5, comment? }  the rider rates the driver of a finished trip,
 *                               once, within 14 days. Staff see ratings on the portal's driver page.
 */
const Body = z.object({ stars: z.number().int().min(1).max(5), comment: z.string().trim().max(500).optional() });

export function registerRatings(app: FastifyInstance, deps: { db: pg.Pool }) {
  const { db } = deps;
  app.post('/v1/trips/:id/rating', async (req, reply) => {
    const me = requireRole(req, reply, 'rider');
    if (!me) return reply;
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const b = Body.safeParse(req.body ?? {});
    if (!b.success) return reply.status(400).send({ error: 'invalid_rating' });
    const t = (await db.query(`SELECT status, driver_id, completed_at FROM trips WHERE id = $1 AND customer_id = $2`, [id, me.userId])).rows[0];
    if (!t) return reply.status(404).send({ error: 'trip_not_found' });
    if (t.status !== 'completed' || !t.driver_id) return reply.status(409).send({ error: 'trip_not_completed' });
    if (Date.now() - new Date(t.completed_at).getTime() > 14 * 86_400_000) return reply.status(409).send({ error: 'rating_too_late' });
    const row = (await db.query(
      `INSERT INTO trip_ratings (trip_id, rider_id, driver_id, stars, comment) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (trip_id) DO NOTHING RETURNING trip_id, stars, comment, created_at`,
      [id, me.userId, t.driver_id, b.data.stars, b.data.comment || null])).rows[0];
    if (!row) return reply.status(409).send({ error: 'already_rated' });
    return reply.status(201).send(row);
  });
}
