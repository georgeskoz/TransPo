import { describe, expect, it } from 'vitest';
import { checkDriverCancel, checkRiderCancel, driverCancelOutcome } from '../src';

describe('cancellation reasons', () => {
  it('lets older rider apps cancel without a reason, but checks one when given', () => {
    expect(checkRiderCancel(undefined, undefined)).toBeNull();
    expect(checkRiderCancel('driver_late', undefined)).toBeNull();
    expect(checkRiderCancel('bored', undefined)).toBe('cancel_reason_invalid');
    expect(checkRiderCancel('other', '  ')).toBe('cancel_note_required');
    expect(checkRiderCancel('other', 'Plus besoin')).toBeNull();
  });

  it('requires a driver reason, and a no-show only after arriving', () => {
    expect(checkDriverCancel('matched', undefined, undefined)).toBe('cancel_reason_required');
    expect(checkDriverCancel('matched', 'rider_no_show', undefined)).toBe('no_show_before_arrival');
    expect(checkDriverCancel('arrived', 'rider_no_show', undefined)).toBeNull();
    expect(checkDriverCancel('matched', 'other', '')).toBe('cancel_note_required');
    expect(checkDriverCancel('matched', 'vehicle_problem', undefined)).toBeNull();
  });

  it('ends the trip for rider-side reasons and finds another driver otherwise', () => {
    expect(driverCancelOutcome('rider_no_show')).toBe('cancelled');
    expect(driverCancelOutcome('rider_asked')).toBe('cancelled');
    expect(driverCancelOutcome('unsafe')).toBe('cancelled');
    expect(driverCancelOutcome('vehicle_problem')).toBe('redispatched');
    expect(driverCancelOutcome('emergency')).toBe('redispatched');
    expect(driverCancelOutcome('other')).toBe('redispatched');
  });
});
