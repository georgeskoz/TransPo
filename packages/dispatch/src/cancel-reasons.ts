import type { TripStatus } from './trip-status';

/**
 * Why a trip was cancelled. The rider and the driver each pick one reason (plus a short note for
 * "other"). The same codes live in packages/client/src/cancel-reasons.ts for the apps and the portal.
 * No cancellation fee is charged for any reason (taxis: decided 2026-12-09).
 */
export const RIDER_CANCEL_REASONS = [
  'waited_too_long', // still looking for a driver
  'driver_late',
  'driver_low_rating',
  'already_left', // took another ride / left
  'changed_plans',
  'wrong_address',
  'other',
] as const;
export type RiderCancelReason = (typeof RIDER_CANCEL_REASONS)[number] | 'not_given';

export const DRIVER_CANCEL_REASONS = [
  'rider_no_show', // only once the driver has arrived
  'rider_asked',
  'unsafe',
  'vehicle_problem',
  'emergency',
  'cant_reach_pickup',
  // On site only (after "Arrived"): the party or their things don't fit. Immediate, no wait.
  'too_many_passengers', // more people than the vehicle seats (over 4 in a standard car)
  'items_dont_fit', // luggage or items too big for the trunk / interior
  'other',
] as const;
export type DriverCancelReason = (typeof DRIVER_CANCEL_REASONS)[number];

/** Physical constraints the driver can only see at the pickup: allowed once arrived, no wait. */
export const ON_SITE_REASONS: readonly DriverCancelReason[] = ['too_many_passengers', 'items_dont_fit'];

/**
 * What happens to the trip when the driver cancels: reasons that come from the rider end it;
 * the others put it back in dispatch so the rider gets another driver.
 */
export function driverCancelOutcome(reason: DriverCancelReason): 'cancelled' | 'redispatched' {
  return reason === 'rider_no_show' || reason === 'rider_asked' || reason === 'unsafe' || ON_SITE_REASONS.includes(reason) ? 'cancelled' : 'redispatched';
}

export type CancelReasonError = 'cancel_reason_required' | 'cancel_reason_invalid' | 'cancel_note_required' | 'no_show_before_arrival'
  | 'no_show_too_early' | 'only_on_site';

/**
 * Check a driver's reason against the trip's status (null = fine). `noShowAt` is when the no-show
 * wait ends (see pickup-rules.ts); without it no wait is enforced.
 */
export function checkDriverCancel(status: TripStatus, reason: string | undefined, note: string | undefined, noShowAt?: Date | null, now: Date = new Date()): CancelReasonError | null {
  if (!reason) return 'cancel_reason_required';
  if (!(DRIVER_CANCEL_REASONS as readonly string[]).includes(reason)) return 'cancel_reason_invalid';
  if (reason === 'other' && !note?.trim()) return 'cancel_note_required';
  if (reason === 'rider_no_show' && status !== 'arrived') return 'no_show_before_arrival';
  if (reason === 'rider_no_show' && noShowAt && now < noShowAt) return 'no_show_too_early';
  if (ON_SITE_REASONS.includes(reason as DriverCancelReason) && status !== 'arrived') return 'only_on_site';
  return null;
}

/** Check a rider's reason (null = fine). Older app builds send no reason: allowed, kept as "not_given". */
export function checkRiderCancel(reason: string | undefined, note: string | undefined): CancelReasonError | null {
  if (!reason) return null;
  if (!(RIDER_CANCEL_REASONS as readonly string[]).includes(reason)) return 'cancel_reason_invalid';
  if (reason === 'other' && !note?.trim()) return 'cancel_note_required';
  return null;
}
