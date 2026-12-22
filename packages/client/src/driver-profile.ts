import type { DriverProfile } from './index';

/**
 * A profile just read from the server over the one on screen. The online mode stays as the driver sees it
 * (a switch may be on its way), unless the account is no longer approved: then the server took them offline.
 */
export function freshProfile(old: DriverProfile | null | undefined, fresh: DriverProfile): DriverProfile {
  return old && fresh.status === 'approved' ? { ...fresh, active_mode: old.active_mode } : fresh;
}
