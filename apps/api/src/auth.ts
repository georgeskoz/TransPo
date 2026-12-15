/**
 * Sign-in and sessions.
 *
 * Riders and drivers are passwordless: they ask for a 6-digit code by SMS (phone) or email, then trade it for
 * - an access token: a JWT valid 15 minutes, sent as `Authorization: Bearer <token>`;
 * - a refresh token: "<session id>.<secret>", valid 60 days, replaced on every refresh.
 *
 * Each session belongs to one app role (rider, driver or admin). The same person can hold a rider and a
 * driver session at once, but a rider token never opens driver or admin endpoints. Nobody can sign up as
 * an admin: only users listed in `staff_members` can open an admin session.
 *
 * Staff (admin portal) are the exception: they sign in with an email and a password that a super admin
 * set for them (POST /v1/auth/staff/login). No codes and no "forgot password" for staff: a super admin
 * resets it (see admin-people.ts). A temporary password opens only the "choose your password" page.
 */
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { SignJWT, jwtVerify } from 'jose';
import { z } from 'zod';
import { hashPassword, passwordProblem, verifyPassword, PASSWORD_MAX } from './staff-password';

export type AppRole = 'rider' | 'driver' | 'admin';
/** Staff roles; what each may open is in staff-access.ts. Only super_admin manages staff and their passwords. */
export type StaffRole = 'super_admin' | 'admin' | 'finance' | 'dispatcher' | 'reviewer';
export const STAFF_ROLES: readonly StaffRole[] = ['super_admin', 'admin', 'finance', 'dispatcher', 'reviewer'];

/** Portal usernames: 3 to 40 of a-z 0-9 . _ - (stored lower case). */
export function normalizeUsername(input: string): string | null {
  const u = input.trim().toLowerCase();
  return /^[a-z0-9][a-z0-9._-]{2,39}$/.test(u) ? u : null;
}

export interface AuthContext {
  userId: string;
  role: AppRole;
  sessionId: string;
  staffRole?: StaffRole;
  /** Staff signed in with a temporary password: only /v1/me, the password change and sign-out work. */
  mustChangePassword?: boolean;
}

/** Admin or super admin: may change accounts, settings and money. */
export const isAdminStaff = (a: Pick<AuthContext, 'staffRole'>) => a.staffRole === 'admin' || a.staffRole === 'super_admin';
export const isSuperAdmin = (a: Pick<AuthContext, 'staffRole'>) => a.staffRole === 'super_admin';

declare module 'fastify' {
  interface FastifyRequest { auth?: AuthContext }
}

export interface OtpMessage {
  channel: 'sms' | 'email'; destination: string; code: string; locale: 'fr-CA' | 'en-CA';
  /** Name riders know the app by in their market (e.g. "Pro Taxi" in Quebec). Default TransPo. */
  brand?: string;
}

/** Delivers one-time codes. Plug in Twilio, SendGrid, etc. */
export interface OtpSender { send(msg: OtpMessage): Promise<void> }

export interface AuthOptions {
  /** HMAC secret for access tokens and code hashes. At least 32 characters. */
  secret: string;
  sender: OtpSender;
  /** Return the code in the /otp/start response. Development and tests only. */
  exposeCodes?: boolean;
  /** Seconds before the same phone or email can get another code. 0 (tests) turns it off; production uses 30. */
  resendCooldownSeconds?: number;
  /**
   * Test phones (E.164) that sign in with the fixed code TEST_PHONE_CODE and get no SMS (AUTH_TEST_PHONES).
   * For a closed pilot before the SMS sender is registered, and for app store reviewers. Works in production,
   * so list only phones you hold; /health/ops warns while any are set.
   */
  testPhones?: ReadonlySet<string>;
  now?: () => Date;
}

/**
 * What a code is for. Only `sign_in` and `recover` codes open a session; `add_email` and `change_phone`
 * codes are tied to the signed-in user who asked, `confirm` codes to the account they confirm an action for.
 */
export type CodePurpose = 'sign_in' | 'recover' | 'add_email' | 'change_phone' | 'confirm';

/** The code test phones (AUTH_TEST_PHONES) sign in with. */
export const TEST_PHONE_CODE = '123456';
/** At most this many test phones, so the list can't quietly become a back door for everyone. */
export const MAX_TEST_PHONES = 50;

const ACCESS_TTL_S = 15 * 60;
const REFRESH_TTL_DAYS = 60;
const CODE_TTL_S = 10 * 60;
const MAX_ATTEMPTS = 5;
const MAX_CODES_PER_WINDOW = 5; // per destination
const CODE_WINDOW_MIN = 15;
const DEFAULT_RESEND_COOLDOWN_S = 30;
/** Staff portal: wrong passwords in a row before the account locks, and for how long. */
export const STAFF_MAX_FAILURES = 5;
export const STAFF_LOCK_MIN = 15;
/** Staff portal: failed sign-ins from one address in STAFF_LOCK_MIN minutes before it is refused (429). */
export const STAFF_MAX_FAILURES_PER_IP = 20;
const ISSUER = 'transpo';
const AUDIENCE = 'transpo-api';

// ----------------------------------------------------------------------------- helpers

/** Canadian/US numbers to E.164. Accepts "(819) 555-0101", "819-555-0101", "+1 819 555 0101". */
export function normalizePhone(input: string): string | null {
  const trimmed = input.trim();
  const digits = trimmed.replace(/\D/g, '');
  if (trimmed.startsWith('+')) return digits.length >= 8 && digits.length <= 15 ? `+${digits}` : null;
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  return null;
}

export function normalizeEmail(input: string): string | null {
  const e = input.trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && e.length <= 254 ? e : null;
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

function safeEqualHex(a: string, b: string) {
  const x = Buffer.from(a, 'hex'), y = Buffer.from(b, 'hex');
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Console sender for development: prints the code in the API log. */
export const logSender = (log: (msg: string) => void = console.log): OtpSender => ({
  async send(m) { log(`[otp] ${m.channel} ${m.destination}: ${m.code}`); },
});

/** The sign-in text, in the rider's language and with their market's brand name. */
export function otpText(m: Pick<OtpMessage, 'code' | 'locale' | 'brand'>): string {
  const brand = m.brand || 'TransPo';
  return m.locale === 'en-CA'
    ? `Your ${brand} code is ${m.code}. It expires in 10 minutes.`
    : `Votre code ${brand} est ${m.code}. Il expire dans 10 minutes.`;
}

/** SMS through Twilio Programmable Messaging (TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM). */
export function twilioSmsSender(env = process.env, fetchImpl: typeof fetch = fetch): OtpSender | null {
  const sid = env.TWILIO_ACCOUNT_SID, token = env.TWILIO_AUTH_TOKEN, from = env.TWILIO_FROM;
  if (!sid || !token || !from) return null;
  return {
    async send(m) {
      if (m.channel !== 'sms') throw new Error('email delivery is not configured');
      const body = otpText(m);
      const res = await fetchImpl(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
        method: 'POST',
        headers: { authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}`, 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ To: m.destination, From: from, Body: body }),
      });
      if (!res.ok) throw new Error(`twilio ${res.status}`);
    },
  };
}

/** Email through SendGrid (SENDGRID_API_KEY, EMAIL_FROM). Used for staff sign-in to the admin portal. */
export function sendgridEmailSender(env = process.env, fetchImpl: typeof fetch = fetch): OtpSender | null {
  const key = env.SENDGRID_API_KEY, from = env.EMAIL_FROM;
  if (!key || !from) return null;
  return {
    async send(m) {
      if (m.channel !== 'email') throw new Error('sms delivery is not configured');
      const en = m.locale === 'en-CA';
      const res = await fetchImpl('https://api.sendgrid.com/v3/mail/send', {
        method: 'POST',
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          personalizations: [{ to: [{ email: m.destination }] }],
          from: { email: from, name: 'TransPo' },
          subject: en ? `Your TransPo code: ${m.code}` : `Votre code TransPo : ${m.code}`,
          content: [{ type: 'text/plain', value: en
            ? `Your sign-in code is ${m.code}. It expires in 10 minutes. If you did not ask for it, ignore this email.`
            : `Votre code de connexion est ${m.code}. Il expire dans 10 minutes. Si vous ne l’avez pas demandé, ignorez ce courriel.` }],
        }),
      });
      if (!res.ok) throw new Error(`sendgrid ${res.status}`);
    },
  };
}

/** Sends SMS codes through `sms` and email codes through `email`; a missing channel falls back to `fallback`. */
export function routeByChannel(sms: OtpSender | null, email: OtpSender | null, fallback: OtpSender | null): OtpSender {
  return {
    async send(m) {
      const s = (m.channel === 'sms' ? sms : email) ?? fallback;
      if (!s) throw new Error(`${m.channel} delivery is not configured`);
      await s.send(m);
    },
  };
}

/** AUTH_TEST_PHONES: comma-separated phone numbers, normalized to E.164. Throws on a bad number or too many. */
export function testPhonesFromEnv(raw: string | undefined): Set<string> {
  const set = new Set<string>();
  for (const part of (raw ?? '').split(',').map((x) => x.trim()).filter(Boolean)) {
    const p = normalizePhone(part);
    if (!p) throw new Error(`AUTH_TEST_PHONES: "${part}" is not a phone number`);
    set.add(p);
  }
  if (set.size > MAX_TEST_PHONES) throw new Error(`AUTH_TEST_PHONES: at most ${MAX_TEST_PHONES} numbers`);
  return set;
}

/** Reads auth settings from the environment. Refuses to start in production without a real secret and sender. */
export function authOptionsFromEnv(env = process.env, log?: (msg: string) => void): AuthOptions {
  const prod = env.NODE_ENV === 'production';
  const testPhones = testPhonesFromEnv(env.AUTH_TEST_PHONES);
  if (testPhones.size) log?.(`AUTH_TEST_PHONES: ${testPhones.size} test phone(s) sign in with code ${TEST_PHONE_CODE} and get no SMS. Remove before real users.`);
  let secret = env.AUTH_SECRET ?? '';
  if (secret.length < 32) {
    if (prod) throw new Error('AUTH_SECRET must be set (32+ characters) in production');
    secret = 'dev-only-secret-change-me-dev-only-secret';
  }
  const sms = twilioSmsSender(env);
  const email = sendgridEmailSender(env);
  // Without Twilio, production can still start when test phones are listed (closed pilot before the SMS
  // sender is registered): those phones sign in with the fixed code, every other phone gets code_not_sent.
  if (prod && ((!sms && !testPhones.size) || !email)) {
    throw new Error('Set TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM (SMS) and SENDGRID_API_KEY, EMAIL_FROM (email) in production');
  }
  const cooldown = Number(env.AUTH_RESEND_COOLDOWN_S ?? DEFAULT_RESEND_COOLDOWN_S);
  return {
    secret, sender: routeByChannel(sms, email, prod ? null : logSender(log)), exposeCodes: !prod && env.AUTH_EXPOSE_CODES === '1',
    resendCooldownSeconds: Number.isFinite(cooldown) && cooldown >= 0 ? cooldown : DEFAULT_RESEND_COOLDOWN_S,
    testPhones,
  };
}

// ----------------------------------------------------------------------------- schemas

const Role = z.enum(['rider', 'driver', 'admin']);
const StartBody = z.object({
  phone: z.string().max(40).optional(),
  email: z.string().max(254).optional(),
  role: Role,
  locale: z.enum(['fr-CA', 'en-CA']).default('fr-CA'),
  /** Rider app's market (e.g. CA-QC): the text then carries that market's brand name. */
  market: z.string().max(40).optional(),
  /** `recover`: "I lost access to my phone number". Email only; opens an existing account, never creates one. */
  purpose: z.enum(['sign_in', 'recover']).default('sign_in'),
}).refine((b) => !!b.phone !== !!b.email, { message: 'Give either phone or email' });
const VerifyBody = z.object({
  challenge_id: z.string().uuid(), code: z.string().regex(/^\d{6}$/),
  /**
   * What the person chose on the first screen. `sign_in`: open an existing account only; when none uses
   * this number or email the answer is 404 `no_account` and the code stays usable, so "Create my account"
   * can send it again with `sign_up`. `sign_up` (or nothing, as older apps send): open or create.
   */
  intent: z.enum(['sign_in', 'sign_up']).optional(),
});
/** `login`: username or email. `email` is accepted too (older portal). */
const StaffLoginBody = z.object({ login: z.string().max(254).optional(), email: z.string().max(254).optional(), password: z.string().min(1).max(PASSWORD_MAX) })
  .refine((b) => !!(b.login ?? b.email), { message: 'Give login' });
const StaffPasswordBody = z.object({ current_password: z.string().min(1).max(PASSWORD_MAX), new_password: z.string().max(PASSWORD_MAX + 1) });
const RefreshBody = z.object({ refresh_token: z.string().min(10).max(200) });
const ProfileBody = z.object({ full_name: z.string().trim().min(1).max(120).optional(), locale: z.enum(['fr-CA', 'en-CA']).optional() });

// ----------------------------------------------------------------------------- plugin

export function registerAuth(app: FastifyInstance, db: pg.Pool, opts: AuthOptions) {
  const key = new TextEncoder().encode(opts.secret);
  const now = opts.now ?? (() => new Date());
  const codeHash = (challengeId: string, code: string) => createHmac('sha256', opts.secret).update(`${challengeId}:${code}`).digest('hex');

  async function accessToken(a: AuthContext) {
    return new SignJWT({ role: a.role, sid: a.sessionId, ...(a.staffRole ? { staff: a.staffRole } : {}), ...(a.mustChangePassword ? { pwc: true } : {}) })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(a.userId)
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setIssuedAt(Math.floor(now().getTime() / 1000))
      .setExpirationTime(Math.floor(now().getTime() / 1000) + ACCESS_TTL_S)
      .sign(key);
  }

  /** Who this user is allowed to be in the requested app. */
  type Eligible = { ok: true; staffRole?: StaffRole; mustChangePassword?: boolean };
  async function eligibility(userId: string, role: AppRole): Promise<Eligible | { ok: false; error: string }> {
    const u = (await db.query(`SELECT disabled_at FROM users WHERE id = $1`, [userId])).rows[0];
    if (!u) return { ok: false, error: 'account_not_found' };
    if (u.disabled_at) return { ok: false, error: 'account_disabled' };
    if (role === 'admin') {
      const s = (await db.query(`SELECT staff_role, must_change_password FROM staff_members WHERE user_id = $1`, [userId])).rows[0];
      if (!s) return { ok: false, error: 'not_staff' };
      return { ok: true, staffRole: s.staff_role, mustChangePassword: s.must_change_password };
    }
    if (role === 'driver') {
      const d = (await db.query(`SELECT status FROM drivers WHERE user_id = $1`, [userId])).rows[0];
      if (d?.status === 'suspended') return { ok: false, error: 'driver_suspended' };
    }
    return { ok: true };
  }

  async function issue(userId: string, role: AppRole, el: Omit<Eligible, 'ok'>, userAgent?: string) {
    const secret = randomBytes(32).toString('base64url');
    const expires = new Date(now().getTime() + REFRESH_TTL_DAYS * 86_400_000);
    const { rows } = await db.query(
      `INSERT INTO auth_sessions (user_id, app_role, refresh_hash, user_agent, expires_at, created_at, last_used_at)
       VALUES ($1, $2, $3, $4, $5, $6, $6) RETURNING id`,
      [userId, role, sha256(secret), userAgent?.slice(0, 300) ?? null, expires, now()]);
    const sessionId = rows[0].id as string;
    return tokens({ userId, role, sessionId, staffRole: el.staffRole, mustChangePassword: el.mustChangePassword }, `${sessionId}.${secret}`);
  }

  async function tokens(a: AuthContext, refresh: string) {
    return { access_token: await accessToken(a), refresh_token: refresh, token_type: 'Bearer', expires_in: ACCESS_TTL_S, role: a.role, user: await profile(a.userId) };
  }

  async function profile(userId: string) {
    const { rows } = await db.query(
      `SELECT u.id, u.phone_e164 AS phone, u.email, u.full_name, u.locale, s.staff_role, s.username, s.must_change_password, d.id AS driver_id,
              (u.phone_verified_at IS NOT NULL) AS phone_verified, (u.email_verified_at IS NOT NULL) AS email_verified
         FROM users u LEFT JOIN staff_members s ON s.user_id = u.id LEFT JOIN drivers d ON d.user_id = u.id
        WHERE u.id = $1`, [userId]);
    return rows[0];
  }

  // Every request: read the bearer token if there is one. Routes decide whether they need it.
  app.addHook('onRequest', async (req) => {
    const token = bearerToken(req);
    if (!token) return;
    try {
      const { payload } = await jwtVerify(token, key, { issuer: ISSUER, audience: AUDIENCE, algorithms: ['HS256'], currentDate: now() });
      const role = Role.safeParse(payload.role);
      if (!payload.sub || !role.success || typeof payload.sid !== 'string') return;
      // A signed-out or deleted account's session is gone at once, not when its 15-minute token runs out.
      const live = await db.query(`SELECT 1 FROM auth_sessions WHERE id = $1 AND revoked_at IS NULL`, [payload.sid]);
      if (!live.rowCount) return;
      req.auth = { userId: payload.sub, role: role.data, sessionId: payload.sid, staffRole: payload.staff as StaffRole | undefined, ...(payload.pwc === true ? { mustChangePassword: true } : {}) };
    } catch {
      // Invalid or expired: treated as signed out; the client refreshes on 401.
    }
  });

  // A temporary password opens nothing but the password change (and reading who you are, signing out).
  const OPEN_WITH_TEMP_PASSWORD = new Set(['/v1/me', '/v1/auth/staff/password', '/v1/auth/logout', '/v1/auth/refresh']);
  app.addHook('preHandler', async (req, reply) => {
    if (!req.auth?.mustChangePassword) return;
    if (OPEN_WITH_TEMP_PASSWORD.has(req.url.split('?')[0]!)) return;
    return reply.status(403).send({ error: 'password_change_required' });
  });

  /**
   * Creates a challenge and sends its code. Shared by sign-in, recovery, contact changes and confirmations
   * that need a fresh code (account deletion). Rate-limited per destination: one code per cooldown
   * (`resend_too_soon`) and at most 5 per 15 minutes (`too_many_codes`); both say when to try again.
   */
  async function startChallenge(
    channel: 'sms' | 'email', destination: string, role: AppRole, locale: 'fr-CA' | 'en-CA', ip: string | null, brand?: string,
    scope: { purpose?: CodePurpose; userId?: string } = {},
  ): Promise<{ ok: true; id: string; code: string; resendAfter: number } | { ok: false; status: number; body: Record<string, string | number> }> {
    // A test phone's own account also gets the fixed code for its email and confirmation codes, so a closed
    // pilot can finish account setup before the email sender is set up.
    let testPhone = channel === 'sms' && !!opts.testPhones?.has(destination);
    if (!testPhone && scope.userId && opts.testPhones?.size) {
      const owner = (await db.query(`SELECT phone_e164 AS phone FROM users WHERE id = $1`, [scope.userId])).rows[0] as { phone: string | null } | undefined;
      testPhone = !!owner?.phone && opts.testPhones.has(owner.phone);
    }
    const t = now().getTime();
    const recent = testPhone ? { rows: [{ n: 0, oldest: null, newest: null }] } : await db.query(
      `SELECT count(*)::int AS n, min(created_at) AS oldest, max(created_at) AS newest FROM otp_challenges WHERE destination = $1 AND created_at > $2`,
      [destination, new Date(t - CODE_WINDOW_MIN * 60_000)]);
    const { n, oldest, newest } = recent.rows[0] as { n: number; oldest: Date | null; newest: Date | null };
    if (n >= MAX_CODES_PER_WINDOW && oldest) {
      const retry = Math.max(1, Math.ceil((oldest.getTime() + CODE_WINDOW_MIN * 60_000 - t) / 1000));
      return { ok: false, status: 429, body: { error: 'too_many_codes', retry_after: retry, detail: `Try again in ${Math.ceil(retry / 60)} minutes.` } };
    }
    const cooldown = testPhone ? 0 : opts.resendCooldownSeconds ?? 0;
    if (cooldown > 0 && newest && newest.getTime() + cooldown * 1000 > t) {
      const retry = Math.max(1, Math.ceil((newest.getTime() + cooldown * 1000 - t) / 1000));
      return { ok: false, status: 429, body: { error: 'resend_too_soon', retry_after: retry, detail: `Wait ${retry} seconds before asking for another code.` } };
    }
    const code = testPhone ? TEST_PHONE_CODE : String(randomInt(0, 1_000_000)).padStart(6, '0');
    const { rows } = await db.query(
      `INSERT INTO otp_challenges (channel, destination, app_role, code_hash, expires_at, ip, created_at, purpose, user_id)
       VALUES ($1, $2, $3, 'pending', $4, $5, $6, $7, $8) RETURNING id`,
      [channel, destination, role, new Date(t + CODE_TTL_S * 1000), ip, now(), scope.purpose ?? 'sign_in', scope.userId ?? null]);
    const id = rows[0].id as string;
    await db.query(`UPDATE otp_challenges SET code_hash = $2 WHERE id = $1`, [id, codeHash(id, code)]);
    if (testPhone) {
      app.log.warn({ destination }, 'test phone: fixed code, nothing sent (AUTH_TEST_PHONES)');
      return { ok: true, id, code, resendAfter: cooldown };
    }
    try {
      await opts.sender.send({ channel, destination, code, locale, ...(brand ? { brand } : {}) });
    } catch (e) {
      app.log.error(e, 'otp delivery failed');
      return { ok: false, status: 502, body: { error: 'code_not_sent' } };
    }
    return { ok: true, id, code, resendAfter: cooldown };
  }

  /** The brand name of a market (the jurisdiction itself or its nearest parent with market settings). */
  async function brandName(market: string): Promise<string | undefined> {
    const { rows } = await db.query(
      `WITH RECURSIVE up AS (
         SELECT id, parent_id, 0 AS depth FROM jurisdictions WHERE code = $1
         UNION ALL SELECT j.id, j.parent_id, up.depth + 1 FROM jurisdictions j JOIN up ON j.id = up.parent_id)
       SELECT m.brand->>'name' AS name FROM up JOIN market_settings m ON m.jurisdiction_id = up.id AND m.effective_from <= now()
        ORDER BY up.depth, m.version DESC LIMIT 1`, [market]);
    return rows[0]?.name ?? undefined;
  }

  /**
   * Counts an attempt and, if the code is right, consumes the challenge. Only challenges made for one of
   * `expect.purposes` (and, when given, for `expect.userId`) count: any other looks expired, so a code sent
   * to confirm an action can never open a session and the other way round.
   */
  async function consumeChallenge(challengeId: string, code: string, expect: { purposes?: CodePurpose[]; userId?: string } = {}):
    Promise<
      | { ok: true; id: string; channel: 'sms' | 'email'; destination: string; app_role: AppRole; purpose: CodePurpose }
      | { ok: false; error: 'code_expired' } | { ok: false; error: 'wrong_code'; attempts_left: number }> {
    // Count the attempt first, atomically, so parallel guesses can't exceed the limit.
    const { rows } = await db.query(
      `UPDATE otp_challenges SET attempts = attempts + 1
        WHERE id = $1 AND consumed_at IS NULL AND expires_at > $2 AND attempts < $3
          AND purpose = ANY($4) AND ($5::uuid IS NULL OR user_id = $5)
        RETURNING id, channel, destination, app_role, code_hash, attempts, purpose`,
      [challengeId, now(), MAX_ATTEMPTS, expect.purposes ?? ['sign_in'], expect.userId ?? null]);
    const ch = rows[0];
    if (!ch) return { ok: false, error: 'code_expired' };
    if (!safeEqualHex(ch.code_hash, codeHash(ch.id, code))) return { ok: false, error: 'wrong_code', attempts_left: Math.max(0, MAX_ATTEMPTS - ch.attempts) };
    const consumed = await db.query(`UPDATE otp_challenges SET consumed_at = $2 WHERE id = $1 AND consumed_at IS NULL`, [ch.id, now()]);
    if (!consumed.rowCount) return { ok: false, error: 'code_expired' };
    return { ok: true, id: ch.id, channel: ch.channel, destination: ch.destination, app_role: ch.app_role, purpose: ch.purpose };
  }

  /** Sends 400 for a failed code: expired, or wrong with the attempts left (0 means ask for a new code). */
  function codeError(reply: FastifyReply, e: { error: 'code_expired' } | { error: 'wrong_code'; attempts_left: number }) {
    return reply.status(400).send(e.error === 'code_expired'
      ? { error: 'code_expired', detail: 'Request a new code.' }
      : { error: 'wrong_code', attempts_left: e.attempts_left });
  }

  // ------------------------------------------------------------------ start: send a code
  app.post('/v1/auth/otp/start', async (req, reply) => {
    const body = StartBody.parse(req.body);
    const channel = body.phone ? 'sms' : 'email';
    const destination = body.phone ? normalizePhone(body.phone) : normalizeEmail(body.email!);
    if (!destination) return reply.status(400).send({ error: body.phone ? 'invalid_phone' : 'invalid_email' });
    // Staff sign in with the password a super admin gave them, never with a code (POST /v1/auth/staff/login).
    if (body.role === 'admin') return reply.status(400).send({ error: body.purpose === 'recover' ? 'recovery_not_available' : 'use_password' });
    // Recovery is by email, for riders and drivers.
    if (body.purpose === 'recover' && channel !== 'email') return reply.status(400).send({ error: 'recovery_not_available' });
    // Same answer whether or not an account exists, so the endpoint can't be used to look people up.
    const brand = body.role === 'rider' && body.market ? await brandName(body.market) : undefined;
    const r = await startChallenge(channel, destination, body.role, body.locale, req.ip, brand, { purpose: body.purpose });
    if (!r.ok) return reply.status(r.status).send(r.body);
    return reply.status(201).send({
      challenge_id: r.id, channel, expires_in: CODE_TTL_S, resend_after: r.resendAfter, ...(opts.exposeCodes ? { dev_code: r.code } : {}),
    });
  });

  // ------------------------------------------------------------------ verify: trade the code for a session
  app.post('/v1/auth/otp/verify', async (req, reply) => {
    const body = VerifyBody.parse(req.body);
    const ch = await consumeChallenge(body.challenge_id, body.code, { purposes: ['sign_in', 'recover'] });
    if (!ch.ok) return codeError(reply, ch);

    const role = ch.app_role as AppRole;
    if (role === 'admin') return reply.status(400).send({ error: 'use_password' }); // a code sent before passwords existed
    const col = ch.channel === 'sms' ? 'phone_e164' : 'email';
    const verifiedCol = ch.channel === 'sms' ? 'phone_verified_at' : 'email_verified_at';
    const lookup = ch.channel === 'sms' ? `phone_e164 = $1` : `lower(email) = $1`;
    let user = (await db.query(`SELECT id FROM users WHERE ${lookup}`, [ch.destination])).rows[0];
    let created = false;
    if (ch.purpose === 'recover') {
      // Only an email the person already confirmed on their account can recover it. Saying so is safe
      // here: the caller has just proved they own this email.
      const owner = (await db.query(`SELECT id FROM users WHERE lower(email) = $1 AND email_verified_at IS NOT NULL`, [ch.destination])).rows[0];
      if (!owner) return reply.status(404).send({ error: 'no_account_for_email' });
      const el = await eligibility(owner.id, role);
      if (!el.ok) return reply.status(403).send({ error: el.error });
      return { ...(await issue(owner.id, role, el, req.headers['user-agent'])), recovered: true, new_account: false };
    }
    if (!user && body.intent === 'sign_in') {
      // "Sign in" with a number no account uses. Saying so is safe: the caller has just proved they own it.
      // Give the code back (the try still counts) so "Create my account" can use it without a new text.
      await db.query(`UPDATE otp_challenges SET consumed_at = NULL WHERE id = $1`, [ch.id]);
      return reply.status(404).send({ error: 'no_account' });
    }
    if (!user) {
      user = (await db.query(
        `INSERT INTO users (${col}, ${verifiedCol}) VALUES ($1, $2)
         ON CONFLICT DO NOTHING RETURNING id`, [ch.destination, now()])).rows[0]
        ?? (await db.query(`SELECT id FROM users WHERE ${lookup}`, [ch.destination])).rows[0];
      created = true;
    } else {
      await db.query(`UPDATE users SET ${verifiedCol} = coalesce(${verifiedCol}, $2) WHERE id = $1`, [user.id, now()]);
    }

    const el = await eligibility(user.id, role);
    if (!el.ok) return reply.status(403).send({ error: el.error });
    return { ...(await issue(user.id, role, el, req.headers['user-agent'])), new_account: created };
  });

  // ------------------------------------------------------------------ staff: email + password
  /**
   * Admin portal sign-in with a username or email. One answer (401 invalid_credentials) for an unknown login, a wrong password and
   * an account with no password yet, so the form can't be used to find staff emails. After
   * STAFF_MAX_FAILURES wrong passwords in a row the account locks for STAFF_LOCK_MIN minutes (423
   * account_locked, retry_after); a super admin's reset unlocks it. Too many failures from one address: 429.
   */
  app.post('/v1/auth/staff/login', async (req, reply) => {
    const body = StaffLoginBody.parse(req.body);
    const typed = (body.login ?? body.email)!;
    const byEmail = typed.includes('@');
    const login = byEmail ? normalizeEmail(typed) : normalizeUsername(typed);
    if (!login) return reply.status(401).send({ error: 'invalid_credentials' });
    const t = now();
    const windowStart = new Date(t.getTime() - STAFF_LOCK_MIN * 60_000);
    const ipFails = (await db.query(
      `SELECT count(*)::int AS n FROM staff_login_attempts WHERE ip = $1 AND NOT ok AND created_at > $2`, [req.ip, windowStart])).rows[0].n as number;
    if (ipFails >= STAFF_MAX_FAILURES_PER_IP) return reply.status(429).send({ error: 'too_many_attempts', retry_after: STAFF_LOCK_MIN * 60 });

    const s = (await db.query(
      `SELECT u.id, u.disabled_at, s.password_hash, s.failed_logins, s.locked_until
         FROM users u JOIN staff_members s ON s.user_id = u.id WHERE ${byEmail ? 'lower(u.email)' : 'lower(s.username)'} = $1`, [login])).rows[0];
    const log = (ok: boolean) => db.query(`INSERT INTO staff_login_attempts (email, ip, ok, created_at) VALUES ($1, $2, $3, $4)`, [login, req.ip, ok, t]);
    if (s?.locked_until && s.locked_until > t) {
      await verifyPassword(body.password, null); // same time as a real check
      await log(false);
      return reply.status(423).send({ error: 'account_locked', retry_after: Math.ceil((s.locked_until.getTime() - t.getTime()) / 1000) });
    }
    const good = await verifyPassword(body.password, s?.password_hash);
    if (!s || !good) {
      await log(false);
      if (s) {
        const r = (await db.query(
          `UPDATE staff_members SET failed_logins = failed_logins + 1,
                  locked_until = CASE WHEN failed_logins + 1 >= $2 THEN $3::timestamptz ELSE locked_until END
            WHERE user_id = $1 RETURNING failed_logins, locked_until`,
          [s.id, STAFF_MAX_FAILURES, new Date(t.getTime() + STAFF_LOCK_MIN * 60_000)])).rows[0];
        if (r.failed_logins >= STAFF_MAX_FAILURES) {
          app.log.warn({ staff: s.id }, 'staff account locked after wrong passwords');
          return reply.status(423).send({ error: 'account_locked', retry_after: STAFF_LOCK_MIN * 60 });
        }
      }
      return reply.status(401).send({ error: 'invalid_credentials' });
    }
    await log(true);
    await db.query(`UPDATE staff_members SET failed_logins = 0, locked_until = NULL WHERE user_id = $1`, [s.id]);
    await db.query(`UPDATE users SET email_verified_at = coalesce(email_verified_at, $2) WHERE id = $1`, [s.id, t]);
    const el = await eligibility(s.id, 'admin');
    if (!el.ok) return reply.status(403).send({ error: el.error });
    return { ...(await issue(s.id, 'admin', el, req.headers['user-agent'])), must_change_password: !!el.mustChangePassword };
  });

  /**
   * A signed-in staff member chooses a new password (needs the current one). Required after a temporary
   * password. Every other portal session of theirs ends; the answer is a fresh session for this browser.
   */
  app.post('/v1/auth/staff/password', async (req, reply) => {
    const a = requireRole(req, reply, 'admin');
    if (!a) return reply;
    const body = StaffPasswordBody.parse(req.body);
    const s = (await db.query(
      `SELECT coalesce(s.username, u.email) AS email, s.password_hash FROM users u JOIN staff_members s ON s.user_id = u.id WHERE u.id = $1`, [a.userId])).rows[0];
    if (!s) return reply.status(403).send({ error: 'not_staff' });
    if (!(await verifyPassword(body.current_password, s.password_hash))) return reply.status(400).send({ error: 'wrong_password' });
    const problem = passwordProblem(body.new_password, s.email);
    if (problem) return reply.status(400).send({ error: problem });
    if (body.new_password === body.current_password) return reply.status(400).send({ error: 'password_unchanged' });
    await db.query(
      `UPDATE staff_members SET password_hash = $2, password_set_at = $3, password_set_by = $1, must_change_password = false,
              failed_logins = 0, locked_until = NULL WHERE user_id = $1`, [a.userId, await hashPassword(body.new_password), now()]);
    await db.query(`UPDATE auth_sessions SET revoked_at = $2 WHERE user_id = $1 AND app_role = 'admin' AND revoked_at IS NULL`, [a.userId, now()]);
    const el = await eligibility(a.userId, 'admin');
    if (!el.ok) return reply.status(403).send({ error: el.error });
    return issue(a.userId, 'admin', el, req.headers['user-agent']);
  });

  // ------------------------------------------------------------------ refresh (rotating)
  app.post('/v1/auth/refresh', async (req, reply) => {
    // A malformed token (e.g. the 'demo' session an older demo-mode build left on the phone) is a 401, not a
    // 400: the apps end the session on 401 and show sign-in, but keep it and retry on anything else.
    const parsed = RefreshBody.safeParse(req.body);
    if (!parsed.success) return reply.status(401).send({ error: 'invalid_refresh_token' });
    const [sid, secret] = parsed.data.refresh_token.split('.');
    if (!sid || !secret || !z.string().uuid().safeParse(sid).success) return reply.status(401).send({ error: 'invalid_refresh_token' });
    const s = (await db.query(`SELECT * FROM auth_sessions WHERE id = $1`, [sid])).rows[0];
    if (!s || s.revoked_at || s.expires_at <= now()) return reply.status(401).send({ error: 'session_ended' });
    const h = sha256(secret);
    if (s.previous_hash && safeEqualHex(h, s.previous_hash)) {
      // An old refresh token came back: someone else may hold a copy. End the session.
      await db.query(`UPDATE auth_sessions SET revoked_at = $2 WHERE id = $1`, [sid, now()]);
      return reply.status(401).send({ error: 'session_ended' });
    }
    if (!safeEqualHex(h, s.refresh_hash)) return reply.status(401).send({ error: 'invalid_refresh_token' });

    const el = await eligibility(s.user_id, s.app_role);
    if (!el.ok) {
      await db.query(`UPDATE auth_sessions SET revoked_at = $2 WHERE id = $1`, [sid, now()]);
      return reply.status(403).send({ error: el.error });
    }
    const next = randomBytes(32).toString('base64url');
    const rotated = await db.query(
      `UPDATE auth_sessions SET previous_hash = refresh_hash, refresh_hash = $2, last_used_at = $3
        WHERE id = $1 AND refresh_hash = $4 AND revoked_at IS NULL`, [sid, sha256(next), now(), s.refresh_hash]);
    if (!rotated.rowCount) return reply.status(401).send({ error: 'invalid_refresh_token' }); // lost a race with another refresh
    return tokens({ userId: s.user_id, role: s.app_role, sessionId: sid, staffRole: el.staffRole, mustChangePassword: el.mustChangePassword }, `${sid}.${next}`);
  });

  // ------------------------------------------------------------------ sign out
  app.post('/v1/auth/logout', async (req, reply) => {
    const a = requireAuth(req, reply);
    if (!a) return reply;
    await db.query(`UPDATE auth_sessions SET revoked_at = $2 WHERE id = $1 AND revoked_at IS NULL`, [a.sessionId, now()]);
    return reply.status(204).send();
  });

  // ------------------------------------------------------------------ profile
  app.get('/v1/me', async (req, reply) => {
    const a = requireAuth(req, reply);
    if (!a) return reply;
    return { role: a.role, user: await profile(a.userId) };
  });

  app.patch('/v1/me', async (req, reply) => {
    const a = requireAuth(req, reply);
    if (!a) return reply;
    const b = ProfileBody.parse(req.body);
    await db.query(`UPDATE users SET full_name = coalesce($2, full_name), locale = coalesce($3, locale) WHERE id = $1`,
      [a.userId, b.full_name ?? null, b.locale ?? null]);
    return { role: a.role, user: await profile(a.userId) };
  });

  return { startChallenge, consumeChallenge, codeError, profile, codeTtlSeconds: CODE_TTL_S, exposeCodes: !!opts.exposeCodes };
}

export type AuthHelpers = ReturnType<typeof registerAuth>;

// ----------------------------------------------------------------------------- guards

/**
 * The access token from `Authorization: Bearer …`, or for websockets (browsers can't set headers
 * there) from a `bearer.<token>` entry in Sec-WebSocket-Protocol.
 */
export function bearerToken(req: FastifyRequest): string | null {
  const h = req.headers.authorization;
  if (h?.startsWith('Bearer ')) return h.slice(7);
  const proto = req.headers['sec-websocket-protocol'];
  if (typeof proto === 'string') {
    const hit = proto.split(',').map((p) => p.trim()).find((p) => p.startsWith('bearer.'));
    if (hit) return hit.slice(7);
  }
  return null;
}

/** Returns the signed-in caller, or sends 401 and returns null. */
export function requireAuth(req: FastifyRequest, reply: FastifyReply): AuthContext | null {
  if (req.auth) return req.auth;
  reply.status(401).send({ error: 'unauthenticated' });
  return null;
}

/** Returns the caller if their session is for `role`, else sends 401/403 and returns null. */
export function requireRole(req: FastifyRequest, reply: FastifyReply, role: AppRole): AuthContext | null {
  const a = requireAuth(req, reply);
  if (!a) return null;
  if (a.role !== role) {
    reply.status(403).send({ error: 'wrong_app', detail: `This needs a ${role} sign-in.` });
    return null;
  }
  return a;
}

/** Signed-in driver with a driver profile. Sends 401/403/404 and returns null otherwise. */
export async function requireDriver(req: FastifyRequest, reply: FastifyReply, db: pg.Pool): Promise<(AuthContext & { driverId: string }) | null> {
  const a = requireRole(req, reply, 'driver');
  if (!a) return null;
  const d = (await db.query(`SELECT id FROM drivers WHERE user_id = $1`, [a.userId])).rows[0];
  if (!d) {
    reply.status(404).send({ error: 'driver_not_found', detail: 'Create your driver profile first.' });
    return null;
  }
  return { ...a, driverId: d.id };
}
