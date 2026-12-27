import { describe, expect, it, vi } from 'vitest';
import { appendTrail, runStops, applyTripMessage, connectLive, driverCancelled, driverCancelText, mergeTrail, createClient, nextStep, onRiderScreen, t as strings, type LiveServerMessage, type LiveTrip } from '../src/index';

const trip = (over: Partial<LiveTrip> = {}): LiveTrip => ({
  id: 't1', service_type: 'taxi', status: 'requested', driver_id: null, pickup: { lat: 45.42, lng: -75.7 }, dropoff: { lat: 45.4, lng: -75.68 },
  pickup_address: null, dropoff_address: null, total_cents: 1000, ...over,
});

describe('applyTripMessage', () => {
  it('keeps the running meter on the trip it belongs to', () => {
    const list = applyTripMessage([trip()], { type: 'meter', trip_id: trip().id, distance_m: 2100, wait_seconds: 45, fare_cents: 1290, at: 1 });
    expect(list[0]!.meter).toEqual({ distance_m: 2100, wait_seconds: 45, fare_cents: 1290, at: 1 });
    expect(applyTripMessage([trip()], { type: 'meter', trip_id: 'other', distance_m: 1, wait_seconds: 0, fare_cents: 1, at: 1 })[0]!.meter).toBeUndefined();
  });

  it('merges hello, status and location messages', () => {
    let list = applyTripMessage([], { type: 'hello', role: 'rider', trips: [trip()] });
    list = applyTripMessage(list, { type: 'trip', trip: trip({ status: 'matched', driver_id: 'd1' }) });
    list = applyTripMessage(list, { type: 'driver_location', trip_id: 't1', lat: 1, lng: 2, eta_sec: 60 });
    expect(list).toEqual([expect.objectContaining({ status: 'matched', driver_id: 'd1', driver_location: { lat: 1, lng: 2 } })]);
  });

  it('clears "queued" once the chained ride becomes the driver’s current one', () => {
    let list = applyTripMessage([], { type: 'trip', trip: trip({ status: 'matched', driver_id: 'd1', queued: true }) });
    expect(list[0]!.queued).toBe(true);
    list = applyTripMessage(list, { type: 'trip', trip: trip({ status: 'matched', driver_id: 'd1' }) });
    expect(list[0]!.queued).toBeUndefined();
  });
});

describe('driver cancels (rider side)', () => {
  it('says so while another driver is looked for, and stops once one is found', () => {
    let list = applyTripMessage([trip({ status: 'matched', driver_id: 'd1' })], { type: 'trip', trip: trip({ driver_cancelled: true }) });
    expect(driverCancelled(list[0]!)).toBe(true);
    list = applyTripMessage(list, { type: 'trip', trip: trip({ status: 'matched', driver_id: 'd2' }) });
    expect(list[0]!.driver_cancelled).toBeUndefined();
    expect(driverCancelled(list[0]!)).toBe(false);
  });

  it('keeps a trip the driver cancelled on screen, not one the rider cancelled', () => {
    expect(onRiderScreen(trip({ status: 'cancelled', cancelled_by: 'driver' }))).toBe(true);
    expect(onRiderScreen(trip({ status: 'unfulfilled', driver_cancelled: true }))).toBe(true);
    expect(onRiderScreen(trip({ status: 'cancelled', cancelled_by: 'rider' }))).toBe(false);
    expect(onRiderScreen(trip({ status: 'unfulfilled' }))).toBe(false);
  });

  it('talks about a courier for packages', () => {
    const s = strings('en');
    expect(driverCancelText(trip({ service_type: 'parcel' }), s)).toMatch(/another courier/);
    expect(driverCancelText(trip({ service_type: 'parcel', status: 'cancelled', cancel_reason: 'rider_no_show' }), s)).toMatch(/courier waited/);
    expect(driverCancelText(trip({ status: 'cancelled', cancel_reason: 'items_dont_fit' }), s)).toBe(s.cancelledItems);
  });
});

describe('driver trail', () => {
  it('builds a trail and heading from live positions, and keeps it across a reconnect', () => {
    let list = applyTripMessage([], { type: 'trip', trip: trip({ status: 'matched', driver_id: 'd1' }) });
    list = applyTripMessage(list, { type: 'driver_location', trip_id: 't1', lat: 45.42, lng: -75.69, heading: 90, eta_sec: 120 });
    list = applyTripMessage(list, { type: 'driver_location', trip_id: 't1', lat: 45.42001, lng: -75.69, eta_sec: 120 }); // 1 m: jitter
    list = applyTripMessage(list, { type: 'driver_location', trip_id: 't1', lat: 45.421, lng: -75.69, eta_sec: 100 });
    expect(list[0]!.driver_trail).toEqual([{ lat: 45.42, lng: -75.69 }, { lat: 45.421, lng: -75.69 }]);
    expect(list[0]!.driver_heading).toBe(90); // kept when a fix has no heading
    list = applyTripMessage(list, { type: 'hello', role: 'rider', trips: [trip({ status: 'arrived', driver_id: 'd1' })] });
    expect(list[0]).toMatchObject({ status: 'arrived', driver_trail: [{ lat: 45.42, lng: -75.69 }, { lat: 45.421, lng: -75.69 }] });
  });

  it('caps the trail and merges the server copy with live points', () => {
    let t: { lat: number; lng: number }[] = [];
    for (let i = 0; i < 20; i++) t = appendTrail(t, { lat: 45 + i * 0.001, lng: -75 }, 10, 5);
    expect(t).toHaveLength(5);
    expect(t[4]!.lat).toBeCloseTo(45.019);
    expect(mergeTrail([{ lat: 45, lng: -75 }, { lat: 45.001, lng: -75 }], [{ lat: 45.001, lng: -75 }, { lat: 45.002, lng: -75 }]))
      .toEqual([{ lat: 45, lng: -75 }, { lat: 45.001, lng: -75 }, { lat: 45.002, lng: -75 }]);
  });
});

describe('nextStep', () => {
  it('follows taxi and parcel flows', () => {
    expect(nextStep({ service_type: 'taxi', status: 'arrived' })).toBe('in_progress');
    expect(nextStep({ service_type: 'parcel', status: 'arrived' })).toBe('picked_up');
    expect(nextStep({ service_type: 'parcel', status: 'picked_up' })).toBe('completed');
    expect(nextStep({ service_type: 'taxi', status: 'completed' })).toBeNull();
  });
});

describe('connectLive', () => {
  it('sends the token as a subprotocol, queues messages until open, and reconnects after a drop', async () => {
    vi.useFakeTimers();
    const socks: any[] = [];
    class FakeWS {
      readyState = 0; sent: string[] = []; onopen: any; onclose: any; onmessage: any; onerror: any;
      constructor(public url: string, public protocols?: string[]) { socks.push(this); }
      send(d: string) { this.sent.push(d); }
      close() { this.readyState = 3; this.onclose?.(); }
    }
    const got: LiveServerMessage[] = [];
    let n = 0;
    const conn = connectLive({ baseUrl: 'https://api.test/', role: 'driver', getToken: async () => `tok${++n}`, WebSocketImpl: FakeWS as any, onMessage: (m) => got.push(m) });
    await vi.advanceTimersByTimeAsync(0);
    expect(socks[0].url).toBe('wss://api.test/v1/live?role=driver');
    expect(socks[0].protocols).toEqual(['transpo.v1', 'bearer.tok1']);
    conn.send({ type: 'location', lat: 1, lng: 2 }); // dropped while closed
    conn.send({ type: 'offer_response', trip_id: 't1', accept: true }); // queued
    socks[0].readyState = 1; socks[0].onopen();
    expect(socks[0].sent).toEqual([JSON.stringify({ type: 'offer_response', trip_id: 't1', accept: true })]);
    socks[0].onmessage({ data: JSON.stringify({ type: 'pong' }) });
    expect(got).toEqual([{ type: 'pong' }]);
    socks[0].readyState = 3; socks[0].onclose();
    await vi.advanceTimersByTimeAsync(1000);
    expect(socks).toHaveLength(2);
    expect(socks[1].protocols).toEqual(['transpo.v1', 'bearer.tok2']); // fresh token on reconnect
    conn.close();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(socks).toHaveLength(2);
    vi.useRealTimers();
  });

  it('does not open a socket while signed out', async () => {
    vi.useFakeTimers();
    const socks: any[] = [];
    const got: LiveServerMessage[] = [];
    const conn = connectLive({ baseUrl: 'https://api.test', role: 'rider', getToken: async () => undefined, WebSocketImpl: class { constructor() { socks.push(this); } } as any, onMessage: (m) => got.push(m) });
    await vi.advanceTimersByTimeAsync(0);
    expect(socks).toHaveLength(0);
    expect(got).toEqual([{ type: 'error', error: 'unauthenticated' }]);
    conn.close();
    vi.useRealTimers();
  });
});

describe('demo live feed', () => {
  it('walks a rider request through matched, arrived and completed', async () => {
    vi.useFakeTimers();
    const api = createClient({ demoSpeedup: 10 });
    const seen: string[] = [];
    api.live('rider', { onMessage: (m) => { if (m.type === 'trip') seen.push(m.trip.status); } });
    await api.createTrip({ service_type: 'taxi', pickup: { lat: 45.42, lng: -75.7 }, dropoff: { lat: 45.4, lng: -75.68 } });
    await vi.advanceTimersByTimeAsync(4000);
    expect(seen).toEqual(['requested', 'matched', 'arrived', 'in_progress', 'completed']);
    vi.useRealTimers();
  });

  it('runs a demo taxi meter, then offers a tip on the final amount (never at booking)', async () => {
    vi.useFakeTimers();
    const api = createClient({ demoSpeedup: 10 });
    const meters: number[] = [];
    let done: LiveTrip | undefined;
    api.live('rider', { onMessage: (m) => {
      if (m.type === 'meter') meters.push(m.fare_cents);
      if (m.type === 'trip' && m.trip.status === 'completed') done = m.trip;
    } });
    const trip = await api.createTrip({ service_type: 'taxi', pickup: { lat: 45.42, lng: -75.7 }, dropoff: { lat: 45.4, lng: -75.68 }, tip_rate: 0.15 });
    expect(trip.estimate?.tip_cents ?? 0).toBe(0);
    await vi.advanceTimersByTimeAsync(4000);
    expect(meters.length).toBeGreaterThan(2);
    expect(meters).toEqual([...meters].sort((x, y) => x - y));
    expect(done?.final_cents).toBe(meters.at(-1));
    expect(done?.tip_allowed).toBe(true);
    vi.useRealTimers();
  });

  it('offers a demo driver a trip and needs PIN 1234 to deliver a parcel', async () => {
    vi.useFakeTimers();
    const api = createClient();
    let offer: LiveTrip | undefined;
    const conn = api.live('driver', { onMessage: (m) => { if (m.type === 'offer') offer = m.trip; } });
    await api.setMode('parcel');
    await vi.advanceTimersByTimeAsync(3100);
    expect(offer?.service_type).toBe('parcel');
    conn.send({ type: 'offer_response', trip_id: offer!.id, accept: true });
    await api.updateTripStatus(offer!.id, 'arrived');
    await expect(api.updateTripStatus(offer!.id, 'picked_up')).rejects.toThrow('pickup_photo_required');
    await api.updateTripStatus(offer!.id, 'picked_up', { photo_key: 'pod/demo/pickup.jpg' });
    await expect(api.updateTripStatus(offer!.id, 'completed', { pin: '0000', photo_key: 'x' })).rejects.toThrow('wrong_delivery_pin');
    await expect(api.updateTripStatus(offer!.id, 'completed', { pin: '1234', photo_key: 'x' })).resolves.toMatchObject({ status: 'completed' });
    await api.setMode('offline');
    vi.useRealTimers();
  });

  it('lets a demo courier deliver with a doorstep photo instead of the PIN', async () => {
    vi.useFakeTimers();
    const api = createClient();
    let offer: LiveTrip | undefined;
    const conn = api.live('driver', { onMessage: (m) => { if (m.type === 'offer') offer = m.trip; } });
    await api.setMode('parcel');
    await vi.advanceTimersByTimeAsync(3100);
    expect(offer?.parcel).toMatchObject({ proof_required: 'pin_or_photo', pickup_instructions: expect.any(String), dropoff_instructions: expect.any(String) });
    conn.send({ type: 'offer_response', trip_id: offer!.id, accept: true });
    await api.updateTripStatus(offer!.id, 'arrived');
    await expect(api.updateTripStatus(offer!.id, 'picked_up')).rejects.toThrow('pickup_photo_required');
    await api.updateTripStatus(offer!.id, 'picked_up', { photo_key: 'pod/demo/pickup.jpg' });
    await expect(api.updateTripStatus(offer!.id, 'completed')).rejects.toThrow('delivery_photo_required');
    const { storage_key } = await api.uploadProofPhoto(offer!.id, { uri: 'file:///door.jpg', content_type: 'image/jpeg' });
    const done = await api.updateTripStatus(offer!.id, 'completed', { photo_key: storage_key });
    expect(done.parcel).toMatchObject({ pod_method: 'photo' });
    await api.setMode('offline');
    vi.useRealTimers();
  });

  it('gives a demo sender a tracking link that follows the parcel to delivery', async () => {
    vi.useFakeTimers();
    const api = createClient({ demoSpeedup: 10 });
    const trip = await api.createTrip({
      service_type: 'parcel', pickup: { lat: 45.4255, lng: -75.6925 }, dropoff: { lat: 45.4019, lng: -75.6835 }, dropoff_address: 'Lansdowne Park',
      parcel: { size: 'small', weight_kg: 12, recipient_name: 'Marie Tremblay', recipient_phone: '8195550100', proof_required: 'photo' },
    });
    expect(trip.delivery_pin).toBeUndefined();
    expect(trip.parcel).toMatchObject({ tier: 'medium', upgraded: true, proof_required: 'photo' });
    await vi.advanceTimersByTimeAsync(10);
    expect(await api.track(trip.tracking_token!)).toMatchObject({ status: 'finding_courier', recipient_first_name: 'Marie', needs_pin: false });
    await vi.advanceTimersByTimeAsync(4000);
    expect(await api.track(trip.tracking_token!)).toMatchObject({ status: 'delivered', proof_method: 'photo' });
    expect(await api.deliveryProof(trip.id)).toMatchObject({ method: 'photo' });
    await expect(api.track('nope')).rejects.toMatchObject({ status: 404 });
    vi.useRealTimers();
  });
});

describe('runStops', () => {
  const p = (id: string, status: LiveTrip['status'], service_type: 'taxi' | 'parcel' = 'parcel') =>
    ({ id, service_type, status, driver_id: 'd', pickup: { lat: 0, lng: 0 }, dropoff: { lat: 0, lng: 0 }, pickup_address: null, dropoff_address: null, total_cents: 0 }) as LiveTrip;
  const show = (l: { trip_id: string; kind: string }[]) => l.map((x) => `${x.kind}:${x.trip_id}`);

  it('follows the server order, drops finished stops and leaves taxis out', () => {
    const route = [{ trip_id: 'x', kind: 'dropoff' as const }, { trip_id: 'a', kind: 'pickup' as const }, { trip_id: 'b', kind: 'dropoff' as const }, { trip_id: 'a', kind: 'dropoff' as const }];
    expect(show(runStops([p('a', 'picked_up'), p('b', 'picked_up'), p('x', 'completed'), p('t', 'matched', 'taxi')], route))).toEqual(['dropoff:b', 'dropoff:a']);
  });
  it('works without an order (older server): pickup before drop-off, new parcels last', () => {
    expect(show(runStops([p('a', 'arrived')]))).toEqual(['pickup:a', 'dropoff:a']);
    expect(show(runStops([p('n', 'matched'), p('b', 'picked_up')], [{ trip_id: 'b', kind: 'dropoff' }]))).toEqual(['dropoff:b', 'pickup:n', 'dropoff:n']);
  });
});
