export type TripStatus =
  | 'requested' | 'matched' | 'arrived' | 'in_progress' | 'picked_up' | 'completed' | 'cancelled' | 'unfulfilled';
export type TripActor = 'rider' | 'driver' | 'system';

/**
 * Allowed status changes and who may make them.
 *  taxi:   requested -> matched -> arrived -> in_progress -> completed
 *  parcel: requested -> matched -> arrived -> picked_up   -> completed (recipient PIN checked by the API)
 * Riders may cancel until the passenger is aboard / the parcel is collected.
 */
const DRIVER_STEPS: Record<'taxi' | 'parcel', TripStatus[]> = {
  taxi: ['matched', 'arrived', 'in_progress', 'completed'],
  parcel: ['matched', 'arrived', 'picked_up', 'completed'],
};

export function canTransition(service: 'taxi' | 'parcel', from: TripStatus, to: TripStatus, actor: TripActor): boolean {
  if (actor === 'system') {
    return from === 'requested' && (to === 'matched' || to === 'unfulfilled' || to === 'cancelled');
  }
  if (actor === 'rider') {
    return to === 'cancelled' && (from === 'requested' || from === 'matched' || from === 'arrived');
  }
  const steps = DRIVER_STEPS[service];
  const i = steps.indexOf(from);
  return i >= 0 && steps[i + 1] === to;
}

/** Next step the driver can take, for the driver app's main button. */
export function nextDriverStatus(service: 'taxi' | 'parcel', from: TripStatus): TripStatus | null {
  const steps = DRIVER_STEPS[service];
  const i = steps.indexOf(from);
  return i >= 0 ? steps[i + 1] ?? null : null;
}

export const ACTIVE_STATUSES: TripStatus[] = ['matched', 'arrived', 'in_progress', 'picked_up'];
export const isFinal = (s: TripStatus) => s === 'completed' || s === 'cancelled' || s === 'unfulfilled';
