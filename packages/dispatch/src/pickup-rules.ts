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

/**
 * Stops on a taxi ride (Mr. Kozah 2026-12-17): the rider may add stops between pickup and drop-off.
 * The meter keeps running at each stop (the waiting time is charged as usual); the estimate is the
 * route through every stop. Per market in Paramètres (market_settings.pickup_rules.max_stops), 0 = off.
 */
export const MAX_STOPS_DEFAULT = 3;
export const MAX_STOPS_LIMIT = 5;

/** The market's stop limit (0-5), with the default when missing or out of range. */
export function maxStops(raw: { max_stops?: unknown } | null | undefined): number {
  const v = raw?.max_stops;
  return inRange(v, 0, MAX_STOPS_LIMIT) ? v : MAX_STOPS_DEFAULT;
}

/**
 * Several taxis in one order (Mr. Kozah 2026-12-17): a group needing more than one car. Each taxi is
 * its own trip. Per market in Paramètres (market_settings.pickup_rules.max_taxis), 1 = off.
 */
export const MAX_TAXIS_DEFAULT = 3;
export const MAX_TAXIS_LIMIT = 5;

/** The market's limit of taxis per order (1-5), with the default when missing or out of range. */
export function maxTaxis(raw: { max_taxis?: unknown } | null | undefined): number {
  const v = raw?.max_taxis;
  return inRange(v, 1, MAX_TAXIS_LIMIT) ? v : MAX_TAXIS_DEFAULT;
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

/**
 * Booking a ride for later (Mr. Kozah 2026-12-15), per market in Paramètres (market_settings.scheduling):
 * offers start `lead_min` before the pickup time; a booking must be at least `min_ahead_min` from now and
 * at most `max_days` ahead; the rider is reminded `reminder_min` before.
 */
export interface SchedulingRules { lead_min: number; min_ahead_min: number; max_days: number; reminder_min: number; arrive_buffer_min: number }
/**
 * Mr. Kozah 2026-12-15: offers go out at least an hour before pickup, and a ride can't be booked closer than that.
 * "Arrive by" bookings: pickup = arrival time - trip time - arrive_buffer_min, rounded down to 5 minutes.
 */
export const SCHEDULING_DEFAULT: SchedulingRules = { lead_min: 60, min_ahead_min: 60, max_days: 30, reminder_min: 90, arrive_buffer_min: 30 };
export const SCHEDULING_LIMITS = { lead_min: [15, 240], min_ahead_min: [15, 24 * 60], max_days: [1, 90], reminder_min: [10, 24 * 60], arrive_buffer_min: [0, 120] } as const;

export function schedulingRules(raw: Partial<Record<keyof SchedulingRules, unknown>> | null | undefined): SchedulingRules {
  const r = raw ?? {};
  const out = { ...SCHEDULING_DEFAULT };
  for (const k of Object.keys(SCHEDULING_LIMITS) as (keyof SchedulingRules)[]) {
    const [lo, hi] = SCHEDULING_LIMITS[k];
    if (inRange(r[k], lo, hi)) out[k] = r[k];
  }
  // Dispatch can't start before the booking is allowed to exist.
  if (out.min_ahead_min < out.lead_min) out.min_ahead_min = out.lead_min;
  return out;
}

/** Why a pickup time can't be booked (null = fine). */
export function scheduleError(at: Date, now: Date, rules: SchedulingRules): 'scheduled_too_soon' | 'scheduled_too_far' | null {
  const ms = at.getTime() - now.getTime();
  if (ms < rules.min_ahead_min * 60_000) return 'scheduled_too_soon';
  if (ms > rules.max_days * 86_400_000) return 'scheduled_too_far';
  return null;
}

/** "I want to be there at 6:15": the pickup time to suggest for a trip of `durationS` seconds. */
export function suggestPickup(arriveBy: Date, durationS: number, rules: SchedulingRules): Date {
  const t = arriveBy.getTime() - durationS * 1000 - rules.arrive_buffer_min * 60_000;
  const five = 5 * 60_000;
  return new Date(Math.floor(t / five) * five);
}

/** When offers to drivers start for a booked ride. */
export const dispatchAt = (at: Date, rules: SchedulingRules) => new Date(at.getTime() - rules.lead_min * 60_000);
