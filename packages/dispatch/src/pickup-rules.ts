/**
 * Pickup timing and vehicle size rules (Mr. Kozah 2026-12-15).
 *
 * - Late driver: the clock runs from the driver's acceptance (for a chained ride, from the drop-off
 *   before it) until "Arrived at pickup". Past `delay_warn_min` the trip is flagged late and the rider
 *   is offered another driver or a free cancel; past `delay_alert_min` it is flagged again (second level).
 * - No-show: once the driver taps "Arrived", the rider has `no_show_wait_min` minutes to get in before
 *   the driver may end the trip as a no-show.
 * - Seats: standard cars take up to 4 passengers. A party of 5 or more is offered only to drivers
 *   whose vehicle has that many passenger seats (vans, 6+ seat vehicles). Fares don't change.
 *
 * Per market in admin Paramètres (market_settings.pickup_rules, migration 0025).
 */
export interface PickupRules {
  delay_warn_min: number;
  delay_alert_min: number;
  no_show_wait_min: number;
}

export const PICKUP_RULES_DEFAULT: PickupRules = { delay_warn_min: 12, delay_alert_min: 15, no_show_wait_min: 5 };
/** Limits staff can set (API check and portal form). */
export const DELAY_MIN = 3, DELAY_MAX = 60;
export const NO_SHOW_WAIT_MIN = 1, NO_SHOW_WAIT_MAX = 30;

/** Passenger seats of a standard car, and the most a driver can declare. */
export const STANDARD_SEATS = 4;
export const MAX_SEATS = 8;

const inRange = (v: unknown, lo: number, hi: number): v is number => Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi;

/** The market's rules, with defaults for anything missing or out of range. */
export function pickupRules(raw: Partial<Record<keyof PickupRules, unknown>> | null | undefined): PickupRules {
  const r = raw ?? {};
  const warn = inRange(r.delay_warn_min, DELAY_MIN, DELAY_MAX) ? r.delay_warn_min : PICKUP_RULES_DEFAULT.delay_warn_min;
  const alert = inRange(r.delay_alert_min, DELAY_MIN, DELAY_MAX) && r.delay_alert_min >= warn ? r.delay_alert_min : Math.max(warn, PICKUP_RULES_DEFAULT.delay_alert_min);
  const wait = inRange(r.no_show_wait_min, NO_SHOW_WAIT_MIN, NO_SHOW_WAIT_MAX) ? r.no_show_wait_min : PICKUP_RULES_DEFAULT.no_show_wait_min;
  return { delay_warn_min: warn, delay_alert_min: alert, no_show_wait_min: wait };
}

/** Errors for a staff edit (empty = fine). */
export function pickupRulesErrors(r: PickupRules): ('delay_range' | 'delay_order' | 'no_show_range')[] {
  const out: ('delay_range' | 'delay_order' | 'no_show_range')[] = [];
  if (!inRange(r.delay_warn_min, DELAY_MIN, DELAY_MAX) || !inRange(r.delay_alert_min, DELAY_MIN, DELAY_MAX)) out.push('delay_range');
  else if (r.delay_alert_min < r.delay_warn_min) out.push('delay_order');
  if (!inRange(r.no_show_wait_min, NO_SHOW_WAIT_MIN, NO_SHOW_WAIT_MAX)) out.push('no_show_range');
  return out;
}

/** 0 = on time, 1 = late (first threshold), 2 = very late (second threshold). */
export type DelayLevel = 0 | 1 | 2;

export function delayLevel(transitStartedAt: Date | null | undefined, now: Date, rules: PickupRules): DelayLevel {
  if (!transitStartedAt) return 0;
  const min = (now.getTime() - transitStartedAt.getTime()) / 60_000;
  return min >= rules.delay_alert_min ? 2 : min >= rules.delay_warn_min ? 1 : 0;
}

/** When the driver may tap "No-show": the wait after "Arrived". */
export function noShowAllowedAt(arrivedAt: Date, rules: PickupRules): Date {
  return new Date(arrivedAt.getTime() + rules.no_show_wait_min * 60_000);
}

/** Seats a trip needs from the vehicle: null for a standard party (up to 4). */
export function seatsNeeded(passengers: number | null | undefined): number | null {
  return passengers != null && passengers > STANDARD_SEATS ? passengers : null;
}

/** Whether a vehicle with these passenger seats (null = standard car) can take the party. */
export function fitsParty(seats: number | null | undefined, needed: number | null | undefined): boolean {
  return !needed || (seats ?? STANDARD_SEATS) >= needed;
}
