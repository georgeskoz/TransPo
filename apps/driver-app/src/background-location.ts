import { Platform } from 'react-native';
import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import { createClient, type LocationFix, type Strings, type TransPoClient } from '@transpo/client';
import { deviceStore } from './session-store';
import { feedTripMeter } from './trip-meter';

/**
 * Driver GPS that keeps running with the app in the background or the screen off, so the
 * driver stays matchable (offers then arrive by push) and riders keep seeing the car move.
 *
 * One source of fixes: expo-location's background task. While the app is open and the live
 * socket is up, fixes go over the socket (the "foreground sink"); otherwise they are posted in
 * batches over HTTP. Needs a development build: Expo Go has no background location.
 */
export const LOCATION_TASK = 'transpo-driver-location';

type Sink = (fix: LocationFix) => void;
let foregroundSink: Sink | null = null;
let headlessApi: TransPoClient | undefined;

/** The hook sets this while the app is active and the socket is connected. */
export function setForegroundSink(sink: Sink | null) { foregroundSink = sink; }

export function toFix(l: Location.LocationObject): LocationFix {
  const { latitude, longitude, heading, speed, accuracy } = l.coords;
  return {
    lat: latitude, lng: longitude,
    heading: heading != null && heading >= 0 ? heading : null,
    speed_kmh: speed != null && speed >= 0 ? Math.round(speed * 3.6 * 10) / 10 : null,
    accuracy_m: accuracy ?? null,
    timestamp: Math.round(l.timestamp),
  };
}

// Must run at module load (imported from app/_layout.tsx): the OS can start the app headless
// just to deliver locations, before any screen mounts.
if (Platform.OS !== 'web') {
  TaskManager.defineTask<{ locations: Location.LocationObject[] }>(LOCATION_TASK, async ({ data, error }) => {
    if (error || !data?.locations?.length) return;
    const fixes = data.locations.map(toFix).sort((a, b) => (a.timestamp ?? 0) - (b.timestamp ?? 0));
    // Every fix counts for a running taxi meter, even when only the latest goes to the socket.
    await feedTripMeter(fixes).catch(() => undefined);
    if (foregroundSink) {
      foregroundSink(fixes[fixes.length - 1]!);
      return;
    }
    headlessApi ??= createClient({ baseUrl: process.env.EXPO_PUBLIC_API_URL, role: 'driver', store: deviceStore('transpo.driver.session') });
    try { await headlessApi.sendLocations(fixes); } catch { /* offline or signed out: the next batch will try again */ }
  });
}

export type TrackingState = 'off' | 'background' | 'foreground_only' | 'denied';

/**
 * Start tracking. Asks for "while using" first, then "always" (Android 11+ sends the driver to
 * Settings for that). Falls back to foreground-only tracking when "always" is refused or the
 * runtime has no background location (web, Expo Go).
 */
export async function startTracking(s: Strings, brandColor: string): Promise<TrackingState> {
  const fg = await Location.requestForegroundPermissionsAsync();
  if (!fg.granted) return 'denied';
  if (Platform.OS === 'web' || !(await TaskManager.isAvailableAsync())) return 'foreground_only';
  let bg = await Location.getBackgroundPermissionsAsync();
  if (!bg.granted && bg.canAskAgain) bg = await Location.requestBackgroundPermissionsAsync();
  if (!bg.granted) return 'foreground_only';
  if (await Location.hasStartedLocationUpdatesAsync(LOCATION_TASK)) return 'background';
  try {
    await Location.startLocationUpdatesAsync(LOCATION_TASK, {
      accuracy: Location.Accuracy.High,
      timeInterval: 5_000,
      distanceInterval: 20,
      // In the background, deliver in batches to spare the battery (the API takes up to 100 fixes per post).
      deferredUpdatesInterval: 10_000,
      activityType: Location.ActivityType.AutomotiveNavigation,
      pausesUpdatesAutomatically: false,
      showsBackgroundLocationIndicator: true,
      foregroundService: { notificationTitle: s.bgLocationTitle, notificationBody: s.bgLocationBody, notificationColor: brandColor, killServiceOnDestroy: false },
    });
  } catch {
    return 'foreground_only'; // e.g. Expo Go
  }
  return 'background';
}

export async function stopTracking() {
  if (Platform.OS === 'web') return;
  try {
    if (await Location.hasStartedLocationUpdatesAsync(LOCATION_TASK)) await Location.stopLocationUpdatesAsync(LOCATION_TASK);
  } catch { /* task never registered */ }
}
