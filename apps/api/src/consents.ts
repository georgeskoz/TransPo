/**
 * Consent to the legal documents (terms, privacy policy, driver contract).
 *
 *   GET  /v1/me/consents   what this person accepted: [{ document, version, accepted_at }]
 *   POST /v1/me/consents   { documents: [{ document, version }], locale } records acceptance
 *
 * Which documents a rider or driver must accept, and their current versions, are in
 * packages/client/src/legal.ts: the apps ask for whatever is pending (new account or new version) and
 * send it here. Each acceptance is kept with its date, app, language, IP and device, as proof of
 * consent (Quebec Law 25 s.14, PIPEDA principle 4.3).
 */
import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import { requireAuth } from './auth';

const Doc = z.object({
  document: z.string().regex(/^[a-z0-9-]{1,40}$/),
  version: z.string().regex(/^[0-9A-Za-z.-]{1,20}$/),
});
const AcceptBody = z.object({
  documents: z.array(Doc).min(1).max(20),
  locale: z.enum(['fr-CA', 'en-CA']).default('fr-CA'),
});

export interface Consent { document: string; version: string; accepted_at: string }

export async function listConsents(db: pg.Pool, userId: string): Promise<Consent[]> {
  const { rows } = await db.query(
    `SELECT document, version, accepted_at FROM user_consents WHERE user_id = $1 ORDER BY accepted_at DESC, document`, [userId]);
  return rows;
}

export function registerConsents(app: FastifyInstance, deps: { db: pg.Pool; now?: () => Date }) {
  const { db } = deps;
  const now = deps.now ?? (() => new Date());

  app.get('/v1/me/consents', async (req, reply) => {
    const a = requireAuth(req, reply);
    if (!a) return reply;
    return { consents: await listConsents(db, a.userId) };
  });

  app.post('/v1/me/consents', async (req, reply) => {
    const a = requireAuth(req, reply);
    if (!a) return reply;
    const body = AcceptBody.parse(req.body);
    const ua = req.headers['user-agent']?.slice(0, 300) ?? null;
    for (const d of body.documents) {
      await db.query(
        `INSERT INTO user_consents (user_id, document, version, app_role, locale, ip, user_agent, accepted_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (user_id, document, version) DO NOTHING`,
        [a.userId, d.document, d.version, a.role, body.locale, req.ip, ua, now()]);
    }
    return reply.status(201).send({ consents: await listConsents(db, a.userId) });
  });
}
