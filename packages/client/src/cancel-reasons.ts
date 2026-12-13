import type { TripStatusName } from './index';

/**
 * Cancellation reasons shown in the apps. Same codes as packages/dispatch/src/cancel-reasons.ts (the
 * API checks them). Labels are in i18n.ts (cancelReasons) and in the admin portal's dictionary.
 */
export const RIDER_CANCEL_REASONS = ['waited_too_long', 'driver_late', 'driver_low_rating', 'already_left', 'changed_plans', 'wrong_address', 'other'] as const;
export type RiderCancelReason = (typeof RIDER_CANCEL_REASONS)[number];
export const DRIVER_CANCEL_REASONS = ['rider_no_show', 'rider_asked', 'unsafe', 'vehicle_problem', 'emergency', 'cant_reach_pickup', 'other'] as const;
export type DriverCancelReason = (typeof DRIVER_CANCEL_REASONS)[number];
/** Every code staff can see, including "not_given" (cancelled from an app version without the reason list). */
export type CancelReason = RiderCancelReason | DriverCancelReason | 'not_given';

/** Reasons that make sense at this point: "driver late" or "low rating" only once a driver is assigned. */
export function riderReasonsFor(status: TripStatusName): RiderCancelReason[] {
  const noDriver = status === 'requested';
  return RIDER_CANCEL_REASONS.filter((r) => (noDriver ? r !== 'driver_late' && r !== 'driver_low_rating' : r !== 'waited_too_long'));
}

/** "Customer didn't show up" only after the driver tapped "Arrived". */
export function driverReasonsFor(status: TripStatusName): DriverCancelReason[] {
  return DRIVER_CANCEL_REASONS.filter((r) => r !== 'rider_no_show' || status === 'arrived');
}

/** Rider no-show, rider asked and unsafe end the trip; other reasons give the rider another driver. */
export const driverCancelEndsTrip = (r: DriverCancelReason) => r === 'rider_no_show' || r === 'rider_asked' || r === 'unsafe';
