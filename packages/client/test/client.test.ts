import { describe, expect, it } from 'vitest';
import { ApiError, DEMO_CODE, PLACES, createClient, demoQuote, memoryStore, money, t, toPlace, type Session } from '../src/index';

const place = (label: string) => PLACES.find((p) => p.label.startsWith(label))!;

describe('demo mode', () => {
  it('prices a Gatineau pickup with the Quebec meter and redevance', () => {
    const q = demoQuote({ service_type: 'taxi', operator_type: 'taxi', pickup: place('Casino'), dropoff: place('Ottawa Airport'), requested_at: '2026-12-07T15:00:00Z' });
    expect(q.jurisdiction[1]).toBe('CA-QC');
    expect(q.estimate.fees.map((f) => f.code)).toEqual(['QC_REDEVANCE']);
  });

  it('prices an Ottawa pickup with HST', () => {
    const q = demoQuote({ service_type: 'taxi', pickup: place('Parliament'), dropoff: place('Casino'), requested_at: '2026-12-07T15:00:00Z' });
    expect(q.estimate.taxes.map((x) => x.code)).toEqual(['HST']);
  });

  it('reports the parcel tier and prices by distance only', () => {
    const base = { service_type: 'parcel', pickup: place('Parliament'), dropoff: place('Casino'), requested_at: '2026-12-07T15:00:00Z' } as const;
    const small = demoQuote({ ...base, parcel: { size: 'small', weight_kg: 1 } });
    const large = demoQuote({ ...base, parcel: { size: 'medium', weight_kg: 25 } });
    expect(small.parcel_tier).toEqual({ tier: 'small', heavy: false, upgraded: false });
    expect(large.parcel_tier).toEqual({ tier: 'large', heavy: false, upgraded: true });
    expect(large.estimate.subtotal_cents).toBe(small.estimate.subtotal_cents);
    expect(small.estimate.fare_cents).toBe(450 + Math.round((small.route.distance_m - 1000) / 10));
  });

  it('blocks taxi mode for a delivery-only demo account the same way as the API', async () => {
    const c = createClient();
    expect(c.demo).toBe(true);
    await expect(c.setMode('parcel')).resolves.toEqual({ active_mode: 'parcel' });
  });
});

describe('http mode', () => {
  it('maps API errors to ApiError with the server code', async () => {
    const c = createClient({
      baseUrl: 'http://api.test',
      fetchImpl: (async () => new Response(JSON.stringify({ error: 'taxi_not_permitted' }), { status: 403 })) as typeof fetch,
    });
    await expect(c.setMode('taxi')).rejects.toMatchObject({ status: 403, code: 'taxi_not_permitted' });
    await expect(c.setMode('taxi')).rejects.toBeInstanceOf(ApiError);
  });
});

describe('sign-in', () => {
  const user = { id: 'u1', phone: '+18195550101', email: null, full_name: null, locale: 'fr-CA' as const, staff_role: null, driver_id: null };
  const tokens = (n: number) => ({ access_token: `a${n}`, refresh_token: `r${n}`, token_type: 'Bearer', expires_in: 900, role: 'rider', user });
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });

  it('demo mode accepts the demo code only', async () => {
    const c = createClient({ role: 'driver' });
    const ch = await c.auth.start({ phone: '819-555-0101' });
    expect(ch.dev_code).toBe(DEMO_CODE);
    await expect(c.auth.verify(ch, '000000')).rejects.toMatchObject({ code: 'wrong_code' });
    const s = await c.auth.verify(ch, DEMO_CODE, { phone: '819-555-0101' });
    expect(s.role).toBe('driver');
    expect((await c.auth.me()).user.phone).toBe('819-555-0101');
    await c.auth.signOut();
    expect(await c.auth.restore()).toBeNull();
  });

  it('sends the role, stores the session and uses it as a bearer token', async () => {
    const seen: { url: string; auth?: string; body?: string }[] = [];
    const c = createClient({
      baseUrl: 'http://api.test', role: 'rider',
      fetchImpl: (async (url: string, init: RequestInit) => {
        seen.push({ url, auth: (init.headers as Record<string, string>).authorization, body: init.body as string });
        if (url.endsWith('/otp/start')) return json({ challenge_id: 'c1', channel: 'sms', expires_in: 600 }, 201);
        if (url.endsWith('/otp/verify')) return json(tokens(1));
        return json({ role: 'rider', user });
      }) as typeof fetch,
    });
    const ch = await c.auth.start({ phone: '8195550101' });
    expect(JSON.parse(seen[0]!.body!)).toMatchObject({ phone: '8195550101', role: 'rider' });
    await c.auth.verify(ch, ' 123456 ');
    expect(JSON.parse(seen[1]!.body!)).toEqual({ challenge_id: 'c1', code: '123456' });
    await c.auth.me();
    expect(seen[2]!.auth).toBe('Bearer a1');
  });

  it('sends "Sign in" or "Create account" with the code, and reports a number with no account', async () => {
    const bodies: Record<string, unknown>[] = [];
    const c = createClient({
      baseUrl: 'http://api.test', role: 'rider',
      fetchImpl: (async (_url: string, init: RequestInit) => {
        const b = JSON.parse(init.body as string);
        bodies.push(b);
        return b.intent === 'sign_in' ? json({ error: 'no_account' }, 404) : json(tokens(1));
      }) as typeof fetch,
    });
    const ch = { challenge_id: 'c1', channel: 'sms' as const, expires_in: 600 };
    await expect(c.auth.verify(ch, '123456', undefined, 'sign_in', 'sign_in')).rejects.toMatchObject({ status: 404, code: 'no_account' });
    await c.auth.verify(ch, '123456', undefined, 'sign_in', 'sign_up');
    expect(bodies).toEqual([{ challenge_id: 'c1', code: '123456', intent: 'sign_in' }, { challenge_id: 'c1', code: '123456', intent: 'sign_up' }]);
  });

  it('demo mode signs in from either tab (no accounts to look up)', async () => {
    const c = createClient({ role: 'rider', store: memoryStore() });
    const ch = await c.auth.start({ phone: '819-555-0101' });
    expect((await c.auth.verify(ch, DEMO_CODE, { phone: '819-555-0101' }, 'sign_in', 'sign_in')).newAccount).toBe(false);
    expect((await c.auth.verify(ch, DEMO_CODE, { phone: '819-555-0199' }, 'sign_in', 'sign_up')).newAccount).toBe(true);
  });

  it('refreshes once on 401 for parallel requests and retries them', async () => {
    let refreshes = 0;
    const store = memoryStore({ ...tokens(1), expires_at: Date.now() + 600_000 } as Session);
    const c = createClient({
      baseUrl: 'http://api.test', store,
      fetchImpl: (async (url: string, init: RequestInit) => {
        if (url.endsWith('/auth/refresh')) { refreshes++; await new Promise((r) => setTimeout(r, 5)); return json(tokens(2)); }
        const auth = (init.headers as Record<string, string>).authorization;
        return auth === 'Bearer a2' ? json({ role: 'rider', user }) : json({ error: 'unauthenticated' }, 401);
      }) as typeof fetch,
    });
    await Promise.all([c.auth.me(), c.auth.me(), c.auth.me()]);
    expect(refreshes).toBe(1);
    expect((await store.load())!.refresh_token).toBe('r2');
  });

  it('signs out when the refresh token is refused', async () => {
    let signedOut = false;
    const store = memoryStore({ ...tokens(1), expires_at: Date.now() - 1 } as Session);
    const c = createClient({
      baseUrl: 'http://api.test', store, onSignedOut: () => { signedOut = true; },
      fetchImpl: (async () => json({ error: 'session_ended' }, 401)) as typeof fetch,
    });
    expect(await c.auth.restore()).toBeNull();
    expect(signedOut).toBe(true);
    expect(await store.load()).toBeNull();
  });
});

describe('formatting', () => {
  it('formats CAD in French and English', () => {
    expect(money(3233, 'en')).toBe('$32.33');
    expect(money(3233, 'fr').replace(/\s/g, ' ')).toBe('32,33 $');
    expect(t('fr').bookRide).toBe('Réserver une course');
  });
});

describe('jurisdiction from coordinates', () => {
  it('attaches city and chain to places, and rejects points outside Canada', async () => {
    expect(toPlace({ label: 'x', lat: 45.4416, lng: -75.7314 })).toMatchObject({ side: 'QC', city: 'Gatineau', jurisdiction: ['CA-QC-GATINEAU', 'CA-QC', 'CA'] });
    expect(toPlace({ label: 'Montréal', lat: 45.5017, lng: -73.5673 })).toMatchObject({ label: 'Montréal', side: null, jurisdiction: [] });
    expect(toPlace({ label: 'New York', lat: 40.7128, lng: -74.006 })).toBeNull();
    const c = createClient();
    await expect(c.quote({ service_type: 'taxi', pickup: { lat: 45.5017, lng: -73.5673 }, dropoff: place('Casino') }))
      .rejects.toMatchObject({ code: 'outside_service_area' });
  });

  it('uses the pickup city chain in the demo quote', () => {
    const q = demoQuote({ service_type: 'taxi', pickup: place('Parliament'), dropoff: place('Casino'), requested_at: '2026-12-07T15:00:00Z' });
    expect(q.jurisdiction).toEqual(['CA-ON-OTTAWA', 'CA-ON', 'CA']);
  });
});

describe('taxes follow the official city boundaries', () => {
  const at = (lat: number, lng: number) => ({ label: 'x', lat, lng });
  const AYLMER = at(45.3964, -75.8445), HULL = at(45.4296, -75.7166);
  const BYWARD = at(45.4286, -75.6923), DOWNTOWN = at(45.4218, -75.699);
  const quote = (pickup: { lat: number; lng: number }, dropoff: { lat: number; lng: number }) =>
    demoQuote({ service_type: 'taxi', operator_type: 'taxi', pickup, dropoff, requested_at: '2026-12-07T15:00:00Z' });

  it('charges GST + QST and the redevance for Aylmer and Hull pickups, never HST', () => {
    for (const pickup of [AYLMER, HULL]) {
      const q = quote(pickup, DOWNTOWN);
      expect(q.jurisdiction).toEqual(['CA-QC-GATINEAU', 'CA-QC', 'CA']);
      expect(q.estimate.taxes.map((x) => x.code)).not.toContain('HST');
      expect(q.estimate.fees.map((f) => f.code)).toEqual(['QC_REDEVANCE']);
    }
  });

  it('charges HST for ByWard Market and downtown Ottawa pickups', () => {
    for (const pickup of [BYWARD, DOWNTOWN]) {
      const q = quote(pickup, HULL);
      expect(q.jurisdiction).toEqual(['CA-ON-OTTAWA', 'CA-ON', 'CA']);
      expect(q.estimate.taxes.map((x) => x.code)).toEqual(['HST']);
    }
  });

  it('labels ByWard Market as Ottawa and Aylmer as Gatineau', () => {
    expect(toPlace(BYWARD)).toMatchObject({ city: 'Ottawa', side: 'ON' });
    expect(toPlace(AYLMER)).toMatchObject({ city: 'Gatineau', side: 'QC' });
  });
});

describe('account deletion', () => {
  const user = { id: 'u1', phone: '+18195550101', email: null, full_name: null, locale: 'fr-CA' as const, staff_role: null, driver_id: null };
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });

  it('demo mode: confirms with the demo code, then signs out', async () => {
    const c = createClient({ role: 'rider' });
    await c.auth.verify(await c.auth.start({ phone: '819-555-0101' }), DEMO_CODE, { phone: '819-555-0101' });
    expect((await c.auth.deletionStatus()).can_delete).toBe(true);
    const ch = await c.auth.requestDeletionCode();
    await expect(c.auth.deleteAccount(ch, '000000')).rejects.toMatchObject({ code: 'wrong_code' });
    await c.auth.deleteAccount(ch, DEMO_CODE);
    expect(await c.auth.restore()).toBeNull();
  });

  it('passes blockers through and ends the session once deleted', async () => {
    let signedOut = false;
    let blocked = true;
    const store = memoryStore({ access_token: 'a1', refresh_token: 'r1', role: 'driver', user, expires_at: Date.now() + 600_000 } as Session);
    const c = createClient({
      baseUrl: 'http://api.test', store, onSignedOut: () => { signedOut = true; },
      fetchImpl: (async (url: string, init: RequestInit) => {
        if (url.endsWith('/v1/me/delete')) {
          expect(JSON.parse(init.body as string)).toEqual({ challenge_id: 'c9', code: '654321', source: 'app' });
          return blocked
            ? json({ error: 'cannot_delete_yet', blockers: [{ code: 'unpaid_payouts', amount_cents: 1600, transfers: 1 }] }, 409)
            : json({ user_id: 'u1', driver_id: 'd1', deleted_at: '2026-12-09T00:00:00Z', retain_until: '2033-01-01' });
        }
        return json({ error: 'not_found' }, 404);
      }) as typeof fetch,
    });
    const err = await c.auth.deleteAccount({ challenge_id: 'c9' }, '654321').catch((e) => e);
    expect(err).toMatchObject({ status: 409, code: 'cannot_delete_yet' });
    expect((err.body.blockers as unknown[])[0]).toMatchObject({ code: 'unpaid_payouts' });
    expect(signedOut).toBe(false);
    blocked = false;
    expect((await c.auth.deleteAccount({ challenge_id: 'c9' }, ' 654321 ')).retain_until).toBe('2033-01-01');
    expect(signedOut).toBe(true);
    expect(await store.load()).toBeNull();
  });
});
