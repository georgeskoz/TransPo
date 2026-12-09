// Rider-facing ETAs on real roads, with as few road-provider calls as possible. No database needed.
import { describe, expect, it } from 'vitest';
import type { EtaProvider, LatLng } from '@transpo/dispatch';
import { LiveHub } from '../src/live/hub';

const PICKUP = { lat: 45.4236, lng: -75.7009 }; // Parliament
const START = { lat: 45.4019, lng: -75.6835 }; // Lansdowne, ~2.8 km away
const CLOSER = { lat: 45.4128, lng: -75.6922 }; // about halfway
const DRIVER = 'driver-eta-1';

class CountingEta implements EtaProvider {
  calls: [LatLng, LatLng][] = [];
  fail = false;
  constructor(private sec: number) {}
  async matrix(o: LatLng[], d: LatLng[]) {
    this.calls.push([o[0]!, d[0]!]);
    if (this.fail) throw new Error('google down');
    return [[this.sec]];
  }
}

async function hubWith(eta: EtaProvider) {
  const hub = new LiveHub({ eta, log: () => undefined });
  await hub.ready;
  await hub.setProfile({ driver_id: DRIVER, can_drive_taxi: true, can_deliver_parcel: false, active_mode: 'taxi', permits: [], capacity_units: 6, acceptance_rate: 0.9 });
  await hub.updateLocation(DRIVER, START.lat, START.lng);
  return hub;
}

describe('rider ETA', () => {
  it('uses the road time, then scales it down between refreshes without asking again', async () => {
    const eta = new CountingEta(900); // 15 min in traffic, much more than a straight line says
    const hub = await hubWith(eta);
    expect(await hub.etaTo(DRIVER, PICKUP)).toBe(900);
    expect(eta.calls).toHaveLength(1);

    await hub.updateLocation(DRIVER, CLOSER.lat, CLOSER.lng);
    const half = (await hub.etaTo(DRIVER, PICKUP))!;
    expect(eta.calls).toHaveLength(2); // moved > 800 m: asked again
    expect(half).toBe(900);

    // Small moves: no new call, the ETA shrinks with the distance left.
    const nudged = { lat: CLOSER.lat + 0.002, lng: CLOSER.lng - 0.0005 };
    await hub.updateLocation(DRIVER, nudged.lat, nudged.lng);
    const after = (await hub.etaTo(DRIVER, PICKUP))!;
    expect(eta.calls).toHaveLength(2);
    expect(after).toBeLessThan(900);
    expect(after).toBeGreaterThan(600);
    await hub.close();
  });

  it('falls back to the straight-line estimate when the road provider fails', async () => {
    const eta = new CountingEta(900);
    eta.fail = true;
    const hub = await hubWith(eta);
    const sec = (await hub.etaTo(DRIVER, PICKUP))!;
    expect(sec).toBeGreaterThan(300); // ~2.8 km x 1.3 at 30 km/h ≈ 7 min
    expect(sec).toBeLessThan(600);
    await hub.close();
  });

  it('has no ETA for a driver who is not on the map', async () => {
    const hub = new LiveHub({ eta: new CountingEta(60) });
    expect(await hub.etaTo('nobody', PICKUP)).toBeNull();
    await hub.close();
  });
});
