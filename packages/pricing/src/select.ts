import type { ServiceType, TariffProfile, TaxRules } from './types.js';

/** 'HH:MM' wall-clock time in an IANA time zone. */
export function localTimeHHMM(at: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(at);
  const h = parts.find((p) => p.type === 'hour')?.value ?? '00';
  const m = parts.find((p) => p.type === 'minute')?.value ?? '00';
  return `${h}:${m}`;
}

/** True when hhmm falls inside [start, end] inclusive; handles windows that wrap midnight. */
export function inWindow(hhmm: string, start: string, end: string): boolean {
  return start <= end ? hhmm >= start && hhmm <= end : hhmm >= start || hhmm <= end;
}

/**
 * Picks the tariff for a trip start time. `chain` lists tariffs per jurisdiction from
 * most specific (municipality) to least (country); the first level that has any tariff
 * for the service wins, so a city tariff overrides the provincial one.
 */
export function selectTariff(
  chain: TariffProfile[][],
  service: ServiceType,
  at: Date,
  timeZone: string,
): TariffProfile {
  const hhmm = localTimeHHMM(at, timeZone);
  for (const level of chain) {
    const forService = level.filter((t) => t.service_type === service);
    if (forService.length === 0) continue;
    const match = forService.find((t) => inWindow(hhmm, t.window_start, t.window_end));
    if (match) return match;
    throw new Error(`No ${service} tariff window covers ${hhmm}; check the tariff windows for gaps`);
  }
  throw new Error(`No ${service} tariff configured for this jurisdiction`);
}

/**
 * Merges tax profiles along a jurisdiction chain (most specific first).
 * Tax components come from the most specific level that defines any;
 * per-trip fees accumulate from every level (a city fee adds to a provincial one).
 */
export function mergeTaxRules(chain: (TaxRules | null | undefined)[]): TaxRules {
  const withComponents = chain.find((r) => r && r.components.length > 0);
  if (!withComponents) throw new Error('No sales tax components configured for this jurisdiction');
  const seen = new Set<string>();
  const fees = chain.flatMap((r) => r?.fees ?? []).filter((f) => (seen.has(f.code) ? false : (seen.add(f.code), true)));
  return { components: withComponents.components, fees };
}
