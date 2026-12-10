// AUTH_TEST_PHONES: listed phones sign in with code 123456 and get no SMS (closed pilot before the
// SMS sender is registered). Settings parsing runs without a database; the sign-in flow needs DATABASE_URL.
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp, createPool } from '../src/app';
import { authOptionsFromEnv, testPhonesFromEnv, TEST_PHONE_CODE, type OtpMessage } from '../src/auth';

const PROD = { NODE_ENV: 'production', AUTH_SECRET: 'x'.repeat(40), SENDGRID_API_KEY: 'SG.test', EMAIL_FROM: 'no-reply@transpo.test' };

describe('AUTH_TEST_PHONES settings', () => {
  it('normalizes the numbers and refuses bad ones', () => {
    expect([...testPhonesFromEnv(' 819 555 0791, +1 (819) 555-0792 ')]).toEqual(['+18195550791', '+18195550792']);
    expect(testPhonesFromEnv(undefined).size).toBe(0);
    expect(() => testPhonesFromEnv('819-555')).toThrow(/not a phone number/);
    expect(() => testPhonesFromEnv(Array.from({ length: 51 }, (_, i) => `81955${String(10000 + i)}`).join(','))).toThrow(/at most 50/);
  });

  it('lets production start without Twilio only when test phones are listed', () => {
    expect(() => authOptionsFromEnv(PROD)).toThrow(/TWILIO/);
    expect(authOptionsFromEnv({ ...PROD, AUTH_TEST_PHONES: '8195550791' }).testPhones?.has('+18195550791')).toBe(true);
  });
});

const url = process.env.DATABASE_URL;

describe.skipIf(!url)('AUTH_TEST_PHONES sign-in (PostGIS)', () => {
  const db = createPool(url);
  const sent: OtpMessage[] = [];
  const TEST = '+18195550791', OTHER = '+18195550793';
  const app = buildApp({
    db,
    auth: { secret: 'test-phones-secret-test-phones-secret-1', sender: { async send(m) { sent.push(m); } }, testPhones: new Set([TEST]) },
  });
  const cleanup = async () => {
    await db.query(`DELETE FROM otp_challenges WHERE destination = ANY($1)`, [[TEST, OTHER]]);
    await db.query(`DELETE FROM users WHERE phone_e164 = ANY($1)`, [[TEST, OTHER]]);
  };
  afterAll(async () => { await cleanup(); await app.close(); await db.end(); });
  const post = (u: string, payload: object) => app.inject({ method: 'POST', url: u, payload });

  it('signs a test phone in with the fixed code, without sending a text', async () => {
    await cleanup();
    const start = await post('/v1/auth/otp/start', { phone: '819-555-0791', role: 'driver' });
    expect(start.statusCode).toBe(201);
    expect(start.json()).not.toHaveProperty('dev_code');
    expect(sent).toHaveLength(0);
    const wrong = await post('/v1/auth/otp/verify', { challenge_id: start.json().challenge_id, code: '000000' });
    expect(wrong.statusCode).toBe(400);
    const ok = await post('/v1/auth/otp/verify', { challenge_id: start.json().challenge_id, code: TEST_PHONE_CODE });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().access_token).toBeTruthy();
  });

  it('still texts a random code to every other phone', async () => {
    const start = await post('/v1/auth/otp/start', { phone: OTHER, role: 'rider' });
    expect(start.statusCode).toBe(201);
    expect(sent.at(-1)).toMatchObject({ destination: OTHER });
    const bad = await post('/v1/auth/otp/verify', { challenge_id: start.json().challenge_id, code: TEST_PHONE_CODE });
    if (sent.at(-1)!.code !== TEST_PHONE_CODE) expect(bad.statusCode).toBe(400);
  });
});
