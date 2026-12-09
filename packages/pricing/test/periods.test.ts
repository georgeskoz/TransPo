import { describe, expect, it } from 'vitest';
import { addFixes, blendTariff, meterByPeriod, partsByTime, periodKeyAt, presets, quote, startMeter, tariffAt } from '../src';

const { CTQ_DAY, CTQ_NIGHT, QC_TAX } = presets;
const TZ = 'America/Toronto';
const QC = [CTQ_DAY, CTQ_NIGHT];
const byId = (id: string) => QC.find((t) => t.id === id);
// 2026-12-10 22:50 in Gatineau (EST, UTC-5).
const T2250 = Date.parse('2026-12-11T03:50:00Z');
const MIN = 60_000;

/** A straight drive north at ~40 km/h, one fix every 10 s. */
function drive(from: number, minutes: number, lat0 = 45.43) {
  return Array.from({ length: minutes * 6 + 1 }, (_, i) => ({ lat: lat0 + i * 0.001, lng: -75.72, at: from + i * 10_000, accuracy_m: 5 }));
}

describe('taxi rates that change during a ride', () => {
  it('finds the tariff in force at a time, across midnight', () => {
    expect(tariffAt(QC, new Date(T2250), TZ)?.period).toBe('day');
    expect(tariffAt(QC, new Date(T2250 + 15 * MIN), TZ)?.period).toBe('night');
    expect(tariffAt(QC, new Date(Date.parse('2026-12-11T09:30:00Z')), TZ)?.period).toBe('night'); // 04:30
    expect(tariffAt(QC, new Date(Date.parse('2026-12-11T10:30:00Z')), TZ)?.period).toBe('day'); // 05:30
  });

  it('counts each stretch under the period it was driven in', () => {
    const fixes = drive(T2250, 20); // 22:50 -> 23:10
    const parts = meterByPeriod(fixes, T2250, periodKeyAt(QC, TZ, CTQ_DAY));
    const day = parts[CTQ_DAY.id]!, night = parts[CTQ_NIGHT.id]!;
    expect(day.distance_m / (day.distance_m + night.distance_m)).toBeCloseTo(0.5, 1);
    // The live meter gives the same split.
    const live = addFixes(startMeter(T2250), fixes, periodKeyAt(QC, TZ, CTQ_DAY));
    expect(live.by_period).toEqual(parts);
    expect(live.distance_m).toBeCloseTo(day.distance_m + night.distance_m, 6);
  });

  it('prices a ride across 23:00 as day rates, then night rates, with the day base fare', () => {
    const parts = { [CTQ_DAY.id]: { distance_m: 5_000, wait_seconds: 120 }, [CTQ_NIGHT.id]: { distance_m: 5_000, wait_seconds: 0 } };
    const t = blendTariff(CTQ_DAY, parts, byId);
    const q = quote(t, QC_TAX, { service_type: 'taxi', operator_type: 'taxi', distance_m: 10_000, wait_seconds: 120 });
    const day = quote(CTQ_DAY, QC_TAX, { service_type: 'taxi', operator_type: 'taxi', distance_m: 10_000, wait_seconds: 120 });
    const night = quote(CTQ_NIGHT, QC_TAX, { service_type: 'taxi', operator_type: 'taxi', distance_m: 10_000, wait_seconds: 120 });
    expect(t.base_fare_cents).toBe(CTQ_DAY.base_fare_cents);
    expect(t.per_min_wait_cents).toBe(CTQ_DAY.per_min_wait_cents); // all the waiting was before 23:00
    expect(q.meter_display_cents).toBeGreaterThan(day.meter_display_cents);
    expect(q.meter_display_cents).toBeLessThan(night.meter_display_cents);
    // Exactly: base + 5 km at day rate + 5 km at night rate + 2 min at day rate.
    const expected = CTQ_DAY.base_fare_cents + 5 * CTQ_DAY.per_km_cents + 5 * CTQ_NIGHT.per_km_cents + 2 * CTQ_DAY.per_min_wait_cents;
    expect(Math.abs(q.meter_display_cents - expected)).toBeLessThanOrEqual(1);
  });

  it('keeps the tariff as is when the whole ride is in one period', () => {
    expect(blendTariff(CTQ_DAY, { [CTQ_DAY.id]: { distance_m: 3_000, wait_seconds: 60 } }, byId)).toBe(CTQ_DAY);
  });

  it('splits by time when there is no GPS trail', () => {
    const parts = partsByTime(QC, TZ, CTQ_DAY, T2250, T2250 + 40 * MIN); // 10 min day, 30 min night
    expect(parts[CTQ_DAY.id]!.distance_m).toBeCloseTo(600, -1);
    expect(parts[CTQ_NIGHT.id]!.distance_m).toBeCloseTo(1800, -1);
  });
});
