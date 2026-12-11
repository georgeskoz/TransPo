// Sign-up and account recovery: resend cooldown, attempts left, consents, confirmed email, lost-phone
// recovery and phone number change. Needs DATABASE_URL (migrated). Phones +1819555078x, emails su-*@transpo.test.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, createPool } from '../src/app';
import type { OtpMessage } from '../src/auth';

const url = process.env.DATABASE_URL;

describe.skipIf(!url)('sign-up and recovery (PostGIS)', () => {
  const db = createPool(url);
  let clock = new Date('2026-12-09T12:00:00Z');
  const tick = (s: number) => { clock = new Date(clock.getTime() + s * 1000); };
  const sent: OtpMessage[] = [];
  const app = buildApp({
    db,
    auth: { secret: 'signup-test-secret-signup-test-secret-12', sender: { async send(m) { sent.push(m); } }, now: () => clock, resendCooldownSeconds: 30 },
    requireRiderEmail: true,
  });
  const P1 = '+18195550781', P2 = '+18195550782', P3 = '+18195550783', P4 = '+18195550784', P5 = '+18195550785', P6 = '+18195550786';
  const E1 = 'su-one@transpo.test', E2 = 'su-two@transpo.test', E3 = 'su-unconfirmed@transpo.test';
  const all = [P1, P2, P3, P4, P5, P6, E1, E2, E3];

  async function cleanup() {
    await db.query(`DELETE FROM otp_challenges WHERE destination = ANY($1)`, [all]);
    await db.query(`DELETE FROM users WHERE phone_e164 = ANY($1) OR lower(email) = ANY($1)`, [all]);
  }
  beforeAll(cleanup);
  afterAll(async () => { await cleanup(); await app.close(); await db.end(); });

  const post = (u: string, payload: object, headers: Record<string, string> = {}) => app.inject({ method: 'POST', url: u, payload, headers });
  const bearer = (t: string) => ({ authorization: `Bearer ${t}` });
  const lastCode = () => sent.at(-1)!.code;
  const wrongFor = (c: string) => (c === '000000' ? '111111' : '000000');
  async function signIn(who: object, role = 'rider', extra: object = {}, intent?: 'sign_in' | 'sign_up') {
    tick(31);
    const s = await post('/v1/auth/otp/start', { ...who, role, ...extra });
    expect(s.statusCode).toBe(201);
    return post('/v1/auth/otp/verify', { challenge_id: s.json().challenge_id, code: lastCode(), ...(intent ? { intent } : {}) });
  }

  it('makes people wait between codes and says for how long', async () => {
    const first = await post('/v1/auth/otp/start', { phone: P1, role: 'rider' });
    expect(first.json()).toMatchObject({ resend_after: 30, expires_in: 600 });
    tick(10);
    const tooSoon = await post('/v1/auth/otp/start', { phone: P1, role: 'rider' });
    expect(tooSoon.statusCode).toBe(429);
    expect(tooSoon.json()).toMatchObject({ error: 'resend_too_soon', retry_after: 20 });
    tick(20);
    expect((await post('/v1/auth/otp/start', { phone: P1, role: 'rider' })).statusCode).toBe(201);
    for (let i = 0; i < 3; i++) { tick(30); await post('/v1/auth/otp/start', { phone: P1, role: 'rider' }); }
    tick(30);
    const capped = await post('/v1/auth/otp/start', { phone: P1, role: 'rider' });
    expect(capped.json()).toMatchObject({ error: 'too_many_codes' });
    // The first of the five codes was sent 2.5 minutes ago: the window frees up 12.5 minutes from now.
    expect(capped.json().retry_after).toBe(15 * 60 - 150);
    tick(15 * 60);
  });

  it('says how many tries are left after a wrong code, and flags new accounts', async () => {
    tick(31);
    const s = (await post('/v1/auth/otp/start', { phone: P2, role: 'rider' })).json();
    const wrong = await post('/v1/auth/otp/verify', { challenge_id: s.challenge_id, code: wrongFor(lastCode()) });
    expect(wrong.json()).toEqual({ error: 'wrong_code', attempts_left: 4 });
    const ok = await post('/v1/auth/otp/verify', { challenge_id: s.challenge_id, code: lastCode() });
    expect(ok.json()).toMatchObject({ new_account: true, user: { phone: P2, phone_verified: true, email_verified: false } });
    expect((await signIn({ phone: P2 })).json().new_account).toBe(false);
  });

  it('"Sign in" never creates an account, and the same code then works for "Create account"', async () => {
    tick(31);
    const s = (await post('/v1/auth/otp/start', { phone: P6, role: 'rider' })).json();
    const code = lastCode();
    const none = await post('/v1/auth/otp/verify', { challenge_id: s.challenge_id, code, intent: 'sign_in' });
    expect(none.statusCode).toBe(404);
    expect(none.json()).toEqual({ error: 'no_account' });
    expect((await db.query(`SELECT 1 FROM users WHERE phone_e164 = $1`, [P6])).rowCount).toBe(0);
    // A wrong code never reveals whether an account exists.
    tick(31);
    const s2 = (await post('/v1/auth/otp/start', { phone: P6, role: 'rider' })).json();
    expect((await post('/v1/auth/otp/verify', { challenge_id: s2.challenge_id, code: wrongFor(lastCode()), intent: 'sign_in' })).json().error).toBe('wrong_code');
    // "Create my account" with the first code, no new text needed.
    const created = await post('/v1/auth/otp/verify', { challenge_id: s.challenge_id, code, intent: 'sign_up' });
    expect(created.statusCode).toBe(200);
    expect(created.json()).toMatchObject({ new_account: true, user: { phone: P6 } });
    // Used up now.
    expect((await post('/v1/auth/otp/verify', { challenge_id: s.challenge_id, code, intent: 'sign_up' })).json().error).toBe('code_expired');
    // Next time "Sign in" opens it; "Create account" with a known number signs in too.
    expect((await signIn({ phone: P6 }, 'rider', {}, 'sign_in')).json()).toMatchObject({ new_account: false, user: { phone: P6 } });
    expect((await signIn({ phone: P6 }, 'rider', {}, 'sign_up')).json()).toMatchObject({ new_account: false });
  });

  it('records consent to the legal documents', async () => {
    const t = (await signIn({ phone: P2 })).json().access_token;
    expect((await app.inject({ url: '/v1/me/consents', headers: bearer(t) })).json()).toEqual({ consents: [] });
    const res = await post('/v1/me/consents', { locale: 'en-CA', documents: [{ document: 'terms-rider', version: '2026-12-09' }, { document: 'privacy-qc', version: '2026-12-09' }] }, { ...bearer(t), 'user-agent': 'test' });
    expect(res.statusCode).toBe(201);
    expect(res.json().consents.map((c: { document: string }) => c.document).sort()).toEqual(['privacy-qc', 'terms-rider']);
    // Accepting again is harmless; a bad id is refused.
    expect((await post('/v1/me/consents', { documents: [{ document: 'terms-rider', version: '2026-12-09' }] }, bearer(t))).statusCode).toBe(201);
    expect((await post('/v1/me/consents', { documents: [{ document: 'Terms; DROP', version: '1' }] }, bearer(t))).statusCode).toBe(400);
    const row = (await db.query(`SELECT c.app_role, c.locale, c.user_agent FROM user_consents c JOIN users u ON u.id = c.user_id WHERE u.phone_e164 = $1 AND document = 'terms-rider'`, [P2])).rows;
    expect(row).toEqual([{ app_role: 'rider', locale: 'en-CA', user_agent: 'test' }]);
    expect((await post('/v1/me/consents', { documents: [{ document: 'terms-rider', version: '2026-12-09' }] })).statusCode).toBe(401);
  });

  it('confirms an email with a code sent to it, and only with that code', async () => {
    const t = (await signIn({ phone: P2 })).json().access_token;
    tick(31);
    const c = (await post('/v1/me/email/code', { email: ' SU-One@transpo.test ' }, bearer(t))).json();
    expect(sent.at(-1)).toMatchObject({ channel: 'email', destination: E1 });
    const code = lastCode();
    // That code can't open a session...
    expect((await post('/v1/auth/otp/verify', { challenge_id: c.challenge_id, code })).json().error).toBe('code_expired');
    // ...and a sign-in code sent to the same email can't confirm it.
    tick(31);
    const signInCode = (await post('/v1/auth/otp/start', { email: E1, role: 'rider' })).json();
    expect((await post('/v1/me/email', { challenge_id: signInCode.challenge_id, code: lastCode() }, bearer(t))).json().error).toBe('code_expired');
    const ok = await post('/v1/me/email', { challenge_id: c.challenge_id, code }, bearer(t));
    expect(ok.json().user).toMatchObject({ email: E1, email_verified: true });
    // With a confirmed email the booking goes on to its usual checks (here: an empty body).
    expect((await post('/v1/trips', {}, bearer(t))).statusCode).toBe(400);
  });

  it('refuses bookings from riders without a confirmed email', async () => {
    const t = (await signIn({ phone: P5 })).json().access_token;
    const r = await post('/v1/trips', {}, bearer(t));
    expect(r.statusCode).toBe(403);
    expect(r.json().error).toBe('email_required');
  });

  it('recovers an account by its confirmed email, then moves it to a new number', async () => {
    const original = (await signIn({ phone: P2 })).json();
    // Recovery is by email only.
    tick(31);
    expect((await post('/v1/auth/otp/start', { phone: P2, role: 'rider', purpose: 'recover' })).json().error).toBe('recovery_not_available');
    const rec = (await signIn({ email: E1 }, 'rider', { purpose: 'recover' })).json();
    expect(rec).toMatchObject({ recovered: true, new_account: false, user: { id: original.user.id, phone: P2 } });

    tick(31);
    const pc = (await post('/v1/me/phone/code', { phone: '819 555 0783' }, bearer(rec.access_token))).json();
    expect(sent.at(-1)).toMatchObject({ channel: 'sms', destination: P3 });
    const wrong = await post('/v1/me/phone', { challenge_id: pc.challenge_id, code: wrongFor(lastCode()) }, bearer(rec.access_token));
    expect(wrong.json()).toMatchObject({ error: 'wrong_code', attempts_left: 4 });
    const moved = await post('/v1/me/phone', { challenge_id: pc.challenge_id, code: lastCode() }, bearer(rec.access_token));
    expect(moved.json().user).toMatchObject({ id: original.user.id, phone: P3 });
    // Whoever still has the old phone is signed out; the recovering device stays in.
    expect((await app.inject({ url: '/v1/me', headers: bearer(original.access_token) })).statusCode).toBe(401);
    expect((await post('/v1/auth/refresh', { refresh_token: original.refresh_token })).statusCode).toBe(401);
    expect((await app.inject({ url: '/v1/me', headers: bearer(rec.access_token) })).json().user.phone).toBe(P3);
    // Signing in with the new number reaches the same account.
    expect((await signIn({ phone: P3 })).json().user.id).toBe(original.user.id);
  });

  it('never recovers through an unknown or unconfirmed email', async () => {
    expect((await signIn({ email: 'su-two@transpo.test' }, 'rider', { purpose: 'recover' })).json().error).toBe('no_account_for_email');
    expect((await db.query(`SELECT 1 FROM users WHERE email = $1`, [E2])).rowCount).toBe(0);
    await db.query(`INSERT INTO users (phone_e164, email) VALUES ($1, $2)`, [P4, E3]);
    expect((await signIn({ email: E3 }, 'rider', { purpose: 'recover' })).json().error).toBe('no_account_for_email');
    tick(31);
    expect((await post('/v1/auth/otp/start', { email: E1, role: 'admin', purpose: 'recover' })).json().error).toBe('recovery_not_available'); // staff: a super admin resets the password
  });

  it('refuses a number or email that belongs to someone else', async () => {
    const t = (await signIn({ phone: P3 })).json().access_token;
    tick(31);
    const pc = (await post('/v1/me/phone/code', { phone: P4 }, bearer(t))).json();
    expect((await post('/v1/me/phone', { challenge_id: pc.challenge_id, code: lastCode() }, bearer(t))).json().error).toBe('phone_in_use');
    tick(31);
    const ec = (await post('/v1/me/email/code', { email: E3 }, bearer(t))).json();
    expect((await post('/v1/me/email', { challenge_id: ec.challenge_id, code: lastCode() }, bearer(t))).json().error).toBe('email_in_use');
    expect((await post('/v1/me/phone/code', { phone: '12' }, bearer(t))).json().error).toBe('invalid_phone');
  });
});
