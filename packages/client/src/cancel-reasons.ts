import type { Strings, TripStatusName } from './index';
import type { LiveTrip } from './live';

/**
 * Cancellation reasons shown in the apps. Same codes as packages/dispatch/src/cancel-reasons.ts (the
 * API checks them). Labels are in i18n.ts (cancelReasons) and in the admin portal's dictionary.
 */
export const RIDER_CANCEL_REASONS = ['waited_too_long', 'driver_late', 'driver_low_rating', 'already_left', 'changed_plans', 'wrong_address', 'other'] as const;
export type RiderCancelReason = (typeof RIDER_CANCEL_REASONS)[number];
export const DRIVER_CANCEL_REASONS = ['rider_no_show', 'too_many_passengers', 'items_dont_fit', 'rider_asked', 'unsafe', 'vehicle_problem', 'emergency', 'cant_reach_pickup', 'other'] as const;
export type DriverCancelReason = (typeof DRIVER_CANCEL_REASONS)[number];
/** Every code staff can see, including "not_given" (cancelled from an app version without the reason list). */
export type CancelReason = RiderCancelReason | DriverCancelReason | 'not_given';

/** Reasons that make sense at this point: "driver late" or "low rating" only once a driver is assigned. */
export function riderReasonsFor(status: TripStatusName): RiderCancelReason[] {
  const noDriver = status === 'requested';
  return RIDER_CANCEL_REASONS.filter((r) => (noDriver ? r !== 'driver_late' && r !== 'driver_low_rating' : r !== 'waited_too_long'));
}

/** Reasons the driver can only give at the pickup: the party or their things don't fit. Immediate. */
export const ON_SITE_REASONS: readonly DriverCancelReason[] = ['too_many_passengers', 'items_dont_fit'];

/**
 * "Customer didn't show up", too many passengers and items don't fit only after the driver tapped
 * "Arrived". The no-show also waits for the no-show clock (noShowReady), which the No-show button handles.
 */
export function driverReasonsFor(status: TripStatusName, noShowReady = true): DriverCancelReason[] {
  return DRIVER_CANCEL_REASONS.filter((r) => {
    if (r === 'rider_no_show') return status === 'arrived' && noShowReady;
    if (ON_SITE_REASONS.includes(r)) return status === 'arrived';
    return true;
  });
}

/** Rider no-show, on-site reasons, rider asked and unsafe end the trip; other reasons give the rider another driver. */
export const driverCancelEndsTrip = (r: DriverCancelReason) => r === 'rider_no_show' || r === 'rider_asked' || r === 'unsafe' || ON_SITE_REASONS.includes(r);

/** Rider: what a driver's cancel means for them (see driverCancelled in live.ts). */
export function driverCancelText(t: Pick<LiveTrip, 'service_type' | 'status' | 'cancel_reason'>, s: Strings): string {
  const parcel = t.service_type === 'parcel';
  if (t.status === 'requested') return s.driverCancelSearching[t.service_type];
  if (t.status === 'unfulfilled') return s.driverCancelNoOther[t.service_type];
  if (t.cancel_reason === 'items_dont_fit') return parcel ? s.courierItems : s.cancelledItems;
  if (t.cancel_reason === 'rider_no_show') return parcel ? s.courierNoShow : s.cancelledNoShow;
  if (t.cancel_reason === 'too_many_passengers' && !parcel) return s.cancelledTooMany;
  return parcel ? s.courierCancelled : s.cancelledByDriver;
}
