import type { MeterReading } from './meter';
import { inWindow, localTimeHHMM } from './select';
import type { TariffProfile } from './types';

/**
 * Taxi rates that change during a ride (CTQ: night rate from 23:00 to 05:00).
 * A taximeter keeps the fare it started with and switches the per-km and per-minute rates
 * when the clock crosses into the next period. These helpers do the same for a meter reading.
 */

/** The tariff among one jurisdiction's tariffs (same service) whose window covers `at`. */
export function tariffAt(tariffs: TariffProfile[], at: Date, timeZone: string): TariffProfile | null {
  const hhmm = localTimeHHMM(at, timeZone);
  return tariffs.find((t) => inWindow(hhmm, t.window_start, t.window_end)) ?? null;
}

/** A period key for a time, for addFixes / meterByPeriod: the id of the tariff in force. */
export function periodKeyAt(tariffs: TariffProfile[], timeZone: string, fallback: TariffProfile): (at: number) => string {
  return (at) => (tariffAt(tariffs, new Date(at), timeZone) ?? fallback).id;
}

/** Cents per km of a tariff, also for increment meters (e.g. 18c per 86 m). */
function perKm(t: TariffProfile): number {
  return t.distance_increment_m && t.distance_increment_cents != null ? (t.distance_increment_cents / t.distance_increment_m) * 1000 : t.per_km_cents;
}

/**
 * One tariff that prices a whole reading exactly like its parts: base fare, minimum and
 * surcharges from the tariff the meter started on; per-km and per-minute rates weighted by the
 * distance and waiting driven under each period's tariff.
 * `parts` maps tariff id -> what was driven under it; `byId` resolves the ids.
 */
export function blendTariff(start: TariffProfile, parts: Record<string, MeterReading>, byId: (id: string) => TariffProfile | undefined): TariffProfile {
  const list = Object.entries(parts).map(([id, r]) => ({ t: byId(id) ?? start, ...r }));
  if (list.every((p) => p.t.id === start.id)) return start;
  const dist = list.reduce((s, p) => s + p.distance_m, 0);
  const wait = list.reduce((s, p) => s + p.wait_seconds, 0);
  return {
    ...start,
    distance_increment_m: null,
    distance_increment_cents: null,
    per_km_cents: dist > 0 ? list.reduce((s, p) => s + perKm(p.t) * p.distance_m, 0) / dist : perKm(start),
    per_min_wait_cents: wait > 0 ? list.reduce((s, p) => s + p.t.per_min_wait_cents * p.wait_seconds, 0) / wait : start.per_min_wait_cents,
  };
}

/**
 * Splits a ride's time between periods when no GPS trail tells how far was driven in each:
 * seconds under each tariff between start and end (sampled per minute), as both distance and
 * waiting weights.
 */
export function partsByTime(tariffs: TariffProfile[], timeZone: string, fallback: TariffProfile, startedAt: number, endedAt: number): Record<string, MeterReading> {
  const key = periodKeyAt(tariffs, timeZone, fallback);
  const out: Record<string, MeterReading> = {};
  for (let t = startedAt; t < endedAt; t += 60_000) {
    const s = Math.min(60, (endedAt - t) / 1000);
    const k = key(t + s * 500);
    out[k] = { distance_m: (out[k]?.distance_m ?? 0) + s, wait_seconds: (out[k]?.wait_seconds ?? 0) + s };
  }
  return out;
}
