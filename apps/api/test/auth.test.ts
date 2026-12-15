// Sign-in, sessions and role separation. Needs DATABASE_URL (migrated); the phone/email helpers run without it.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, createPool } from '../src/app';
import { normalizeEmail, normalizePhone, type OtpMessage } from '../src/auth';
import { staffLogin } from './staff-login';

describe('normalizePhone / normalizeEmail', () => {
  it('turns Canadian numbers into E.164', () => {
    expect(normalizePhone('(819) 555-0199')).toBe('+18195550199');
    expect(normalizePhone('1-613-555-0199')).toBe('+16135550199');
    expect(normalizePhone('+1 613 555 0199')).toBe('+16135550199');
    expect(normalizePhone('555-0199')).toBeNull();
  });
  it('lower-cases and checks emails', () => {
    expect(normalizeEmail(' Marie@Example.CA ')).toBe('marie@example.ca');
    expect(normalizeEmail('nope')).toBeNull();
  });
});

const url = process.env.DATABASE_URL;

describe.skipIf(!url)('auth (PostGIS)', () => {
  const db = createPool(url);
  let clock = new Date('2026-12-08T12:00:00Z');
  const sent: OtpMessage[] = [];
  const app = buildApp({
    db,
    auth: { secret: 'auth-test-secret-auth-test-secret-123456', sender: { async send(m) { sent.push(m); } }, now: () => clock },
  });
  const PHONE = '+18195550177', PHONE2 = '+16135550178', STAFF = 'staff-auth@transpo.test', OUTSIDER = 'outsider@transpo.test';
  const all = [PHONE, PHONE2, STAFF, OUTSIDER];

  async function cleanup() {
    await db.query(`DELETE FROM otp_challenges WHERE destination = ANY($1)`, [all]);
    await db.query(`DELETE FROM drivers WHERE user_id IN (SELECT id FROM users WHERE phone_e164 = ANY($1) OR lower(email) = ANY($1))`, [all]);
    await db.query(`DELETE FROM users WHERE phone_e164 = ANY($1) OR lower(email) = ANY($1)`, [all]);
  }
  beforeAll(async () => {
    await cleanup();
    const u = (await db.query(`INSERT INTO users (email) VALUES ($1) RETURNING id`, [STAFF])).rows[0];
    await db.query(`INSERT INTO staff_members (user_id, staff_role) VALUES ($1, 'reviewer')`, [u.id]);
  });
  afterAll(async () => { await cleanup(); await app.close(); await db.end(); });

  const post = (url: string, payload: object, headers: Record<string, string> = {}) => app.inject({ method: 'POST', url, payload, headers });
  const lastCode = () => sent.at(-1)!.code;
  async function start(who: object, role: string) {
    const res = await post('/v1/auth/otp/start', { ...who, role });
    expect(res.statusCode).toBe(201);
    return res.json().challenge_id as string;
  }
  async function signIn(who: object, role: string) {
    const challenge_id = await start(who, role);
    return post('/v1/auth/otp/verify', { challenge_id, code: lastCode() });
  }
  const bearer = (t: string) => ({ authorization: `Bearer ${t}` });

  it('sends a 6-digit code and never returns it unless asked to', async () => {
    const res = await post('/v1/auth/otp/start', { phone: '819 555 0177', role: 'rider', locale: 'en-CA' });
    expect(res.json()).not.toHaveProperty('dev_code');
    expect(sent.at(-1)).toMatchObject({ channel: 'sms', destination: PHONE, locale: 'en-CA' });
    expect(lastCode()).toMatch(/^\d{6}$/);
    const row = (await db.query(`SELECT code_hash FROM otp_challenges WHERE id = $1`, [res.json().challenge_id])).rows[0];
    expect(row.code_hash).not.toContain(lastCode());
  });

  it('rejects bad input', async () => {
    expect((await post('/v1/auth/otp/start', { phone: '123', role: 'rider' })).json().error).toBe('invalid_phone');
    expect((await post('/v1/auth/otp/start', { phone: PHONE, email: STAFF, role: 'rider' })).statusCode).toBe(400);
    expect((await post('/v1/auth/otp/start', { phone: PHONE, role: 'superuser' })).statusCode).toBe(400);
  });

  it('creates a rider account on first sign-in and serves /v1/me', async () => {
    const res = await signIn({ phone: PHONE }, 'rider');
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({ role: 'rider', token_type: 'Bearer', expires_in: 900, user: { phone: PHONE, staff_role: null, driver_id: null } });
    const me = await app.inject({ url: '/v1/me', headers: bearer(body.access_token) });
    expect(me.json()).toMatchObject({ role: 'rider', user: { phone: PHONE } });
    const patched = await app.inject({ method: 'PATCH', url: '/v1/me', payload: { full_name: 'Marie Tremblay', locale: 'en-CA' }, headers: bearer(body.access_token) });
    expect(patched.json().user).toMatchObject({ full_name: 'Marie Tremblay', locale: 'en-CA' });
    // Same phone again: same account.
    expect((await signIn({ phone: PHONE }, 'rider')).json().user.id).toBe(body.user.id);
  });

  it('allows a code once, and locks it after 5 wrong tries', async () => {
    const id = await start({ phone: PHONE2 }, 'rider');
    const good = lastCode();
    const wrong = good === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) expect((await post('/v1/auth/otp/verify', { challenge_id: id, code: wrong })).json().error).toBe('wrong_code');
    expect((await post('/v1/auth/otp/verify', { challenge_id: id, code: good })).json().error).toBe('code_expired');

    const id2 = await start({ phone: PHONE2 }, 'rider');
    const code2 = lastCode();
    expect((await post('/v1/auth/otp/verify', { challenge_id: id2, code: code2 })).statusCode).toBe(200);
    expect((await post('/v1/auth/otp/verify', { challenge_id: id2, code: code2 })).json().error).toBe('code_expired');
  });

  it('expires codes after 10 minutes', async () => {
    const id = await start({ phone: PHONE2 }, 'rider');
    const code = lastCode();
    clock = new Date(clock.getTime() + 11 * 60_000);
    expect((await post('/v1/auth/otp/verify', { challenge_id: id, code })).json().error).toBe('code_expired');
  });

  it('limits codes per destination', async () => {
    clock = new Date(clock.getTime() + 60 * 60_000);
    for (let i = 0; i < 5; i++) await start({ email: OUTSIDER }, 'rider');
    const res = await post('/v1/auth/otp/start', { email: OUTSIDER, role: 'rider' });
    expect(res.statusCode).toBe(429);
    clock = new Date(clock.getTime() + 16 * 60_000);
    expect((await post('/v1/auth/otp/start', { email: OUTSIDER, role: 'rider' })).statusCode).toBe(201);
  });

  it('opens admin only to staff, by password, never by code', async () => {
    clock = new Date(clock.getTime() + 60 * 60_000);
    expect((await post('/v1/auth/otp/start', { email: STAFF, role: 'admin' })).json().error).toBe('use_password');
    expect((await post('/v1/auth/otp/start', { email: 'Nobody-Here@transpo.test', role: 'admin' })).json().error).toBe('use_password');
    expect((await db.query(`SELECT 1 FROM users WHERE email = 'nobody-here@transpo.test'`)).rowCount).toBe(0);

    const staff = await staffLogin(app, db, STAFF.toUpperCase());
    expect(staff.json()).toMatchObject({ role: 'admin', user: { staff_role: 'reviewer' } });
    expect((await app.inject({ url: '/v1/admin/tariffs', headers: bearer(staff.json().access_token) })).statusCode).toBe(200);

    const rider = await signIn({ email: STAFF }, 'rider');
    expect((await app.inject({ url: '/v1/admin/tariffs', headers: bearer(rider.json().access_token) })).json().error).toBe('wrong_app');
  });

  it('lets a new driver create a profile that starts in review', async () => {
    const s = (await signIn({ phone: PHONE2 }, 'driver')).json();
    const h = bearer(s.access_token);
    expect((await app.inject({ url: '/v1/drivers/me', headers: h })).json().error).toBe('driver_not_found');
    expect((await post('/v1/drivers', { driver_class: 'taxi_and_delivery', vehicle_type: 'bicycle' }, h)).json().error).toBe('taxi_needs_car');
    const created = await post('/v1/drivers', { driver_class: 'delivery_only', vehicle_type: 'ebike_scooter' }, h);
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({ status: 'pending_review', active_mode: 'offline', can_drive_taxi: false });
    expect((await post('/v1/drivers', { driver_class: 'delivery_only' }, h)).statusCode).toBe(409);
    expect((await post('/v1/drivers/me/mode', { mode: 'parcel' }, h)).json().error).toBe('account_not_approved');
    // Rider sessions cannot create driver profiles.
    const r = (await signIn({ phone: PHONE }, 'rider')).json();
    expect((await post('/v1/drivers', { driver_class: 'delivery_only' }, bearer(r.access_token))).statusCode).toBe(403);
  });

  it('expires access tokens after 15 minutes and rotates refresh tokens', async () => {
    const s = (await signIn({ phone: PHONE }, 'rider')).json();
    clock = new Date(clock.getTime() + 16 * 60_000);
    expect((await app.inject({ url: '/v1/me', headers: bearer(s.access_token) })).statusCode).toBe(401);

    const r1 = await post('/v1/auth/refresh', { refresh_token: s.refresh_token });
    expect(r1.statusCode).toBe(200);
    expect(r1.json().refresh_token).not.toBe(s.refresh_token);
    expect((await app.inject({ url: '/v1/me', headers: bearer(r1.json().access_token) })).statusCode).toBe(200);

    // Re-using the old refresh token ends the session, including the newest token.
    expect((await post('/v1/auth/refresh', { refresh_token: s.refresh_token })).statusCode).toBe(401);
    expect((await post('/v1/auth/refresh', { refresh_token: r1.json().refresh_token })).statusCode).toBe(401);
    // A demo-mode session left on the phone: 401 so the app signs out instead of retrying forever.
    expect((await post('/v1/auth/refresh', { refresh_token: 'demo' })).statusCode).toBe(401);
    expect((await post('/v1/auth/refresh', { refresh_token: 'garbage.token' })).statusCode).toBe(401);
  });

  it('ends the session on sign-out', async () => {
    const s = (await signIn({ phone: PHONE }, 'rider')).json();
    expect((await post('/v1/auth/logout', {}, bearer(s.access_token))).statusCode).toBe(204);
    expect((await post('/v1/auth/refresh', { refresh_token: s.refresh_token })).statusCode).toBe(401);
  });

  it('blocks disabled accounts at sign-in and refresh', async () => {
    const s = (await signIn({ phone: PHONE }, 'rider')).json();
    await db.query(`UPDATE users SET disabled_at = now() WHERE phone_e164 = $1`, [PHONE]);
    expect((await post('/v1/auth/refresh', { refresh_token: s.refresh_token })).json().error).toBe('account_disabled');
    expect((await signIn({ phone: PHONE }, 'rider')).json().error).toBe('account_disabled');
  });

  it('rejects tokens signed with another secret', async () => {
    const other = buildApp({ db, auth: { secret: 'a-completely-different-secret-0123456789', sender: { async send() {} }, exposeCodes: true } });
    const st = (await other.inject({ method: 'POST', url: '/v1/auth/otp/start', payload: { phone: PHONE2, role: 'rider' } })).json();
    const s = (await other.inject({ method: 'POST', url: '/v1/auth/otp/verify', payload: { challenge_id: st.challenge_id, code: st.dev_code } })).json();
    await other.close();
    expect((await app.inject({ url: '/v1/me', headers: bearer(s.access_token) })).statusCode).toBe(401);
  });
});

describe('code delivery', () => {
  it('routes SMS to Twilio and email to SendGrid with the right payloads', async () => {
    const { authOptionsFromEnv } = await import('../src/auth');
    const calls: { url: string; body: string }[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (url: string, init: RequestInit) => { calls.push({ url, body: String(init.body) }); return new Response('{}', { status: 201 }); }) as typeof fetch;
    try {
      const opts = authOptionsFromEnv({
        NODE_ENV: 'production', AUTH_SECRET: 'x'.repeat(40), TWILIO_ACCOUNT_SID: 'AC1', TWILIO_AUTH_TOKEN: 't', TWILIO_FROM: '+18195550000',
        SENDGRID_API_KEY: 'SG.k', EMAIL_FROM: 'no-reply@transpo.test',
      });
      expect(opts.exposeCodes).toBe(false);
      await opts.sender.send({ channel: 'sms', destination: '+18195550101', code: '123456', locale: 'fr-CA' });
      await opts.sender.send({ channel: 'email', destination: 'a@b.ca', code: '654321', locale: 'en-CA' });
    } finally { globalThis.fetch = realFetch; }
    expect(calls[0]!.url).toContain('api.twilio.com/2010-04-01/Accounts/AC1/Messages.json');
    expect(new URLSearchParams(calls[0]!.body).get('Body')).toContain('Votre code TransPo est 123456');
    expect(calls[1]!.url).toBe('https://api.sendgrid.com/v3/mail/send');
    expect(JSON.parse(calls[1]!.body).subject).toBe('Your TransPo code: 654321');
  });

  it('refuses to start in production without a secret or providers', async () => {
    const { authOptionsFromEnv } = await import('../src/auth');
    expect(() => authOptionsFromEnv({ NODE_ENV: 'production' })).toThrow(/AUTH_SECRET/);
    expect(() => authOptionsFromEnv({ NODE_ENV: 'production', AUTH_SECRET: 'x'.repeat(40) })).toThrow(/TWILIO/);
  });
});
