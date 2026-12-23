import { useSyncExternalStore } from 'react';
import { useColorScheme } from 'react-native';
import { valueStore } from './session-store';

/** New-ride ring tones: files in assets/sounds, also bundled for pushes (app.json). */
export const RING_TONES = ['classic', 'bells', 'digital', 'melody'] as const;
export type RingTone = (typeof RING_TONES)[number];

/** Menu > Settings, kept on this phone. Outside React too: the offer ring reads it when an offer comes in. */
export interface DeviceSettings {
  ringTone: RingTone;
  ringVolume: 'low' | 'medium' | 'high';
  vibrate: boolean;
  /** Spoken directions (also the speaker button on the navigation screen). */
  voice: boolean;
  /** What "Navigation" opens. */
  navApp: 'transpo' | 'google' | 'waze' | 'apple';
  /** In-app navigation opens by itself when a ride is accepted and when the customer is on board. */
  autoNav: boolean;
  map: 'auto' | 'day' | 'night';
}
const DEFAULTS: DeviceSettings = { ringTone: 'classic', ringVolume: 'high', vibrate: true, voice: true, navApp: 'transpo', autoNav: true, map: 'auto' };
export const RING_VOLUME = { low: 0.35, medium: 0.65, high: 1 } as const;

const store = valueStore('transpo.driver.settings');
let current = DEFAULTS;
let changed = false;
const listeners = new Set<() => void>();
const publish = (next: DeviceSettings) => { current = next; listeners.forEach((f) => f()); };

void store.load().then((raw) => {
  // A choice made before the saved ones were read wins.
  if (raw && !changed) publish({ ...DEFAULTS, ...(JSON.parse(raw) as Partial<DeviceSettings>) });
}).catch(() => undefined);

export const deviceSettings = () => current;
export function saveSettings(p: Partial<DeviceSettings>) {
  changed = true;
  publish({ ...current, ...p });
  void store.save(JSON.stringify(current)).catch(() => undefined);
}
const subscribe = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
export const useDeviceSettings = () => useSyncExternalStore(subscribe, deviceSettings, deviceSettings);

/** Night map, from Settings > Display (or the phone's dark mode). */
export function useNightMap(): boolean {
  const scheme = useColorScheme();
  const { map } = useDeviceSettings();
  return map === 'night' || (map === 'auto' && scheme === 'dark');
}

/** Link that starts driving directions in another app; the web page opens when the app isn't installed. */
export function navigationUrl(app: Exclude<DeviceSettings['navApp'], 'transpo'>, to: { lat: number; lng: number }): string {
  const at = `${to.lat.toFixed(6)},${to.lng.toFixed(6)}`;
  if (app === 'waze') return `https://waze.com/ul?ll=${at}&navigate=yes`;
  if (app === 'apple') return `https://maps.apple.com/?daddr=${at}&dirflg=d`;
  return `https://www.google.com/maps/dir/?api=1&destination=${at}&travelmode=driving`;
}
