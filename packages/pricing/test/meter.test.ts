import { describe, expect, it } from 'vitest';
import { addFixes, checkMeter, meterReading, startMeter, type MeterFix } from '../src/index';

// About 111 m per 0.001° of latitude.
const T0 = 1_700_000_000_000;
const at = (s: number) => T0 + s * 1000;
/** Drives north at ~40 km/h for `secs` seconds starting at `t`, one fix every 5 s. */
function drive(lat: number, t: number, secs: number): MeterFix[] {
  const out: MeterFix[] = [];
  for (let i = 0; i <= secs; i += 5) out.push({ lat: lat + (i * 11.1) / 111_000, lng: -75.7, at: at(t + i) });
  return out;
}

describe('addFixes', () => {
  it('counts distance while moving and waiting below 15 km/h', () => {
    const moving = drive(45.4, 0, 60); // 60 s at 40 km/h ≈ 666 m
    const stopped = [1, 2, 3, 4].map((k) => ({ lat: moving.at(-1)!.lat, lng: -75.7, at: at(60 + k * 15) })); // 60 s stopped
    const m = addFixes(startMeter(at(0)), [...stopped, ...moving]); // any order
    expect(m.distance_m).toBeGreaterThan(640);
    expect(m.distance_m).toBeLessThan(690);
    expect(m.wait_seconds).toBe(60);
  });

  it('ignores vague fixes, fixes before the start, repeats, and long GPS gaps as waiting', () => {
    const base = drive(45.4, 0, 20);
    const m1 = addFixes(startMeter(at(10)), [...base, { lat: 45.5, lng: -75.7, at: at(21), accuracy_m: 200 }]);
    expect(m1.distance_m).toBeLessThan(120); // only the 10 s after the start, the 11 km jump skipped
    const again = addFixes(m1, base);
    expect(again.distance_m).toBe(m1.distance_m);
    const gap = addFixes(m1, [{ lat: m1.last!.lat, lng: -75.7, at: at(20 + 900) }]);
    expect(gap.wait_seconds).toBe(m1.wait_seconds);
  });
});

describe('checkMeter', () => {
  const trail = drive(45.4, 0, 600); // 10 minutes, ~6.7 km
  const trailReading = meterReading(addFixes(startMeter(at(0)), trail));

  it('uses the phone meter when the trail backs it up', () => {
    const device = { distance_m: Math.round(trailReading.distance_m * 1.05), wait_seconds: 30 };
    const c = checkMeter(device, trail, at(0), at(600));
    expect(c).toMatchObject({ source: 'device', ...device });
  });

  it('cuts a phone reading down to what the trail supports', () => {
    const c = checkMeter({ distance_m: 20_000, wait_seconds: 3_000 }, trail, at(0), at(600));
    expect(c.source).toBe('device_adjusted');
    expect(c.distance_m).toBe(Math.round(trailReading.distance_m * 1.15 + 500));
    expect(c.wait_seconds).toBe(Math.min(600, trailReading.wait_seconds + 180));
  });

  it('uses the trail alone when the phone sent nothing, and caps an unverified phone reading by the time driven', () => {
    expect(checkMeter(null, trail, at(0), at(600))).toMatchObject({ source: 'trail', distance_m: trailReading.distance_m });
    const c = checkMeter({ distance_m: 50_000, wait_seconds: 5_000 }, [], at(0), at(600));
    expect(c.source).toBe('device_unverified');
    expect(c.distance_m).toBe(Math.round((600 / 3600) * 130_000));
    expect(c.wait_seconds).toBe(600);
    expect(checkMeter(null, [], at(0), at(600)).source).toBe('none');
  });
});
