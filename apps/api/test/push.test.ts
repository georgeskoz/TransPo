import { describe, expect, it } from 'vitest';
import { expoPushSender, isExpoPushToken, pushSenderFromEnv, PUSH_TEXT, type PushMessage } from '../src/push';

function fakeFetch(responses: { status: number; body: unknown }[]) {
  const calls: { url: string; headers: Record<string, string>; body: any }[] = [];
  const impl = (async (url: string, init: RequestInit) => {
    calls.push({ url, headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) });
    const r = responses.shift() ?? { status: 200, body: { data: [] } };
    return new Response(JSON.stringify(r.body), { status: r.status });
  }) as unknown as typeof fetch;
  return { impl, calls };
}

const msg = (i: number): PushMessage => ({ to: `ExponentPushToken[t${i}]`, title: 't', body: 'b' });

describe('Expo push sender', () => {
  it('sends at most 100 messages per request and keeps ticket order', async () => {
    const f = fakeFetch([
      { status: 200, body: { data: Array.from({ length: 100 }, (_, i) => ({ status: 'ok', id: `a${i}` })) } },
      { status: 200, body: { data: [{ status: 'error', message: 'gone', details: { error: 'DeviceNotRegistered' } }] } },
    ]);
    const tickets = await expoPushSender({ EXPO_ACCESS_TOKEN: 'secret' }, f.impl).send(Array.from({ length: 101 }, (_, i) => msg(i)));
    expect(f.calls.map((c) => c.body.length)).toEqual([100, 1]);
    expect(f.calls[0]!.url).toBe('https://exp.host/--/api/v2/push/send');
    expect(f.calls[0]!.headers.authorization).toBe('Bearer secret');
    expect(tickets).toHaveLength(101);
    expect(tickets[100]).toMatchObject({ status: 'error', details: { error: 'DeviceNotRegistered' } });
  });

  it('retries 429 and 5xx, but not 400', async () => {
    const f = fakeFetch([{ status: 429, body: {} }, { status: 503, body: {} }, { status: 200, body: { data: [{ status: 'ok', id: 'x' }] } }]);
    expect(await expoPushSender({}, f.impl).send([msg(1)])).toEqual([{ status: 'ok', id: 'x' }]);
    expect(f.calls).toHaveLength(3);
    expect(f.calls[0]!.headers.authorization).toBeUndefined();

    const bad = fakeFetch([{ status: 400, body: { errors: [{ code: 'VALIDATION_ERROR' }] } }]);
    await expect(expoPushSender({}, bad.impl).send([msg(1)])).rejects.toThrow(/400/);
    expect(bad.calls).toHaveLength(1);
  });

  it('fetches receipts', async () => {
    const f = fakeFetch([{ status: 200, body: { data: { a: { status: 'ok' }, b: { status: 'error', message: 'x', details: { error: 'DeviceNotRegistered' } } } } }]);
    const r = await expoPushSender({}, f.impl).receipts!(['a', 'b', 'c']);
    expect(f.calls[0]!.url).toBe('https://exp.host/--/api/v2/push/getReceipts');
    expect(f.calls[0]!.body).toEqual({ ids: ['a', 'b', 'c'] });
    expect(Object.keys(r)).toEqual(['a', 'b']);
  });

  it('recognises Expo tokens', () => {
    expect(isExpoPushToken('ExponentPushToken[xxxxxxxxxxxxxxxxxxxxxx]')).toBe(true);
    expect(isExpoPushToken('ExpoPushToken[abc-123_x]')).toBe(true);
    expect(isExpoPushToken('fcm:abc')).toBe(false);
    expect(isExpoPushToken('ExponentPushToken[]')).toBe(false);
  });

  it('picks the provider from the environment', () => {
    expect(pushSenderFromEnv({ PUSH_PROVIDER: 'off' })).toBeNull();
    expect(pushSenderFromEnv({ NODE_ENV: 'production' })?.receipts).toBeTypeOf('function');
    expect(pushSenderFromEnv({}, () => undefined)?.receipts).toBeUndefined(); // log sender
  });

  it('has French and English copy for every notification', () => {
    for (const l of ['fr', 'en'] as const) {
      for (const t of [PUSH_TEXT.offer(l, 'taxi', 3, 'Parliament'), PUSH_TEXT.matched(l, 'parcel', null), PUSH_TEXT.nearby(l, 'taxi'), PUSH_TEXT.arrived(l, 'parcel'),
        PUSH_TEXT.pickedUp(l), PUSH_TEXT.completed(l, 'taxi'), PUSH_TEXT.unfulfilled(l, 'parcel'), PUSH_TEXT.riderCancelled(l, 'taxi')]) {
        expect(t.title.length).toBeGreaterThan(3);
        expect(t.body.length).toBeGreaterThan(3);
      }
    }
    expect(PUSH_TEXT.offer('fr', 'taxi', 3, 'Colline du Parlement').body).toContain('3 min · Colline du Parlement');
    expect(PUSH_TEXT.nearby('fr', 'taxi')).toEqual({ title: 'Votre chauffeur arrive', body: 'Il est à moins de 400 m. Préparez-vous.' });
    expect(PUSH_TEXT.nearby('en', 'parcel', 300)).toEqual({ title: 'Your courier is almost there', body: 'Less than 300 m away. Have the parcel ready.' });
    expect(PUSH_TEXT.arrived('en', 'taxi').title).toBe('Your driver is here');
    expect(PUSH_TEXT.arrived('fr', 'taxi').title).toBe('Votre chauffeur est arrivé');
  });
});
