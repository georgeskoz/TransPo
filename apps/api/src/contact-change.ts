/**
 * Adding an email and changing the phone number of a signed-in rider or driver. Each needs a code sent to
 * the new address, so nobody can attach a phone or email they don't control.
 *
 *   POST /v1/me/email/code  { email, locale }          sends a code to the email
 *   POST /v1/me/email       { challenge_id, code }     saves it as the account's confirmed email
 *   POST /v1/me/phone/code  { phone, locale }          sends a code by SMS to the new number
 *   POST /v1/me/phone       { challenge_id, code }     replaces the number and signs out every other device
 *
 * A confirmed email is what lets a person recover their account when they lose their phone number
 * (POST /v1/auth/otp/start with purpose "recover"): they sign in by email, then confirm a new number here.
 */
import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import { normalizeEmail, normalizePhone, requireAuth, type AuthHelpers } from './auth';

const Locale = z.enum(['fr-CA', 'en-CA']).default('fr-CA');
const EmailBody = z.object({ email: z.string().max(254), locale: Locale });
const PhoneBody = z.object({ phone: z.string().max(40), locale: Locale });
const ConfirmBody = z.object({ challenge_id: z.string().uuid(), code: z.string().regex(/^\d{6}$/) });

export function registerContactChange(app: FastifyInstance, deps: { db: pg.Pool; auth: AuthHelpers; now?: () => Date }) {
  const { db, auth } = deps;
  const now = deps.now ?? (() => new Date());

  /** Riders and drivers only: staff emails are the portal login and are managed by an admin. */
  function caller(req: Parameters<typeof requireAuth>[0], reply: Parameters<typeof requireAuth>[1]) {
    const a = requireAuth(req, reply);
    if (!a) return null;
    if (a.role === 'admin') { reply.status(403).send({ error: 'wrong_app' }); return null; }
    return a;
  }

  app.post('/v1/me/email/code', async (req, reply) => {
    const a = caller(req, reply);
    if (!a) return reply;
    const body = EmailBody.parse(req.body);
    const email = normalizeEmail(body.email);
    if (!email) return reply.status(400).send({ error: 'invalid_email' });
    const r = await auth.startChallenge('email', email, a.role, body.locale, req.ip, undefined, { purpose: 'add_email', userId: a.userId });
    if (!r.ok) return reply.status(r.status).send(r.body);
    return reply.status(201).send({ challenge_id: r.id, channel: 'email', expires_in: auth.codeTtlSeconds, resend_after: r.resendAfter, ...(auth.exposeCodes ? { dev_code: r.code } : {}) });
  });

  app.post('/v1/me/email', async (req, reply) => {
    const a = caller(req, reply);
    if (!a) return reply;
    const body = ConfirmBody.parse(req.body);
    const ch = await auth.consumeChallenge(body.challenge_id, body.code, { purposes: ['add_email'], userId: a.userId });
    if (!ch.ok) return auth.codeError(reply, ch);
    // Checked after the code, so this can't be used to find out which emails have accounts.
    const taken = await db.query(`SELECT 1 FROM users WHERE lower(email) = $1 AND id <> $2`, [ch.destination, a.userId]);
    if (taken.rowCount) return reply.status(409).send({ error: 'email_in_use' });
    await db.query(`UPDATE users SET email = $2, email_verified_at = $3 WHERE id = $1`, [a.userId, ch.destination, now()]);
    return { role: a.role, user: await auth.profile(a.userId) };
  });

  app.post('/v1/me/phone/code', async (req, reply) => {
    const a = caller(req, reply);
    if (!a) return reply;
    const body = PhoneBody.parse(req.body);
    const phone = normalizePhone(body.phone);
    if (!phone) return reply.status(400).send({ error: 'invalid_phone' });
    const r = await auth.startChallenge('sms', phone, a.role, body.locale, req.ip, undefined, { purpose: 'change_phone', userId: a.userId });
    if (!r.ok) return reply.status(r.status).send(r.body);
    return reply.status(201).send({ challenge_id: r.id, channel: 'sms', expires_in: auth.codeTtlSeconds, resend_after: r.resendAfter, ...(auth.exposeCodes ? { dev_code: r.code } : {}) });
  });

  app.post('/v1/me/phone', async (req, reply) => {
    const a = caller(req, reply);
    if (!a) return reply;
    const body = ConfirmBody.parse(req.body);
    const ch = await auth.consumeChallenge(body.challenge_id, body.code, { purposes: ['change_phone'], userId: a.userId });
    if (!ch.ok) return auth.codeError(reply, ch);
    // Another account already uses this number (often a recycled number): support sorts it out by hand.
    const taken = await db.query(`SELECT 1 FROM users WHERE phone_e164 = $1 AND id <> $2`, [ch.destination, a.userId]);
    if (taken.rowCount) return reply.status(409).send({ error: 'phone_in_use' });
    await db.query(`UPDATE users SET phone_e164 = $2, phone_verified_at = $3 WHERE id = $1`, [a.userId, ch.destination, now()]);
    // Whoever has the old number (or a lost phone) is signed out everywhere; this device stays signed in.
    await db.query(`UPDATE auth_sessions SET revoked_at = $3 WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL`, [a.userId, a.sessionId, now()]);
    return { role: a.role, user: await auth.profile(a.userId) };
  });
}
