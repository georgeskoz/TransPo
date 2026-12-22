import { describe, expect, it } from 'vitest';
import { freshProfile, type DriverProfile } from '../src/index';

const base = { id: 'd1', status: 'pending_review', active_mode: 'offline', can_drive_taxi: false, can_deliver_parcel: true } as unknown as DriverProfile;

describe('driver profile re-read', () => {
  it('shows an approval made while the app is open: status and taxi access', () => {
    expect(freshProfile(base, { ...base, status: 'approved', can_drive_taxi: true })).toMatchObject({ status: 'approved', can_drive_taxi: true });
  });
  it('keeps the mode the driver just picked while approved', () => {
    const old = { ...base, status: 'approved', active_mode: 'taxi' } as DriverProfile;
    expect(freshProfile(old, { ...old, active_mode: 'offline' }).active_mode).toBe('taxi');
  });
  it('takes a suspended driver offline', () => {
    const old = { ...base, status: 'approved', active_mode: 'taxi' } as DriverProfile;
    expect(freshProfile(old, { ...old, status: 'suspended', active_mode: 'offline' })).toMatchObject({ status: 'suspended', active_mode: 'offline' });
  });
  it('uses the server profile when there is none yet', () => { expect(freshProfile(undefined, base)).toEqual(base); });
});
