import { useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';
import Constants from 'expo-constants';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import type { Strings, TransPoClient } from '@transpo/client';

/** What the API puts in `data` (see apps/api/src/push.ts). */
export type PushData = { type: 'trip'; trip_id: string; status: string; nearby?: boolean };

/** "Your driver is nearby" and "your driver is here": worth a banner and a sound even with the app open. */
export function alertsInForeground(d: Partial<PushData> | undefined): boolean {
  return d?.type === 'trip' && (d.nearby === true || d.status === 'arrived');
}

// While the app is open the live socket already shows the trip on screen, so most notifications
// that arrive in the foreground stay silent. "Nearby" and "arrived" still show, so the rider
// looking at another screen (or with the phone in a pocket) knows to head out.
Notifications.setNotificationHandler({
  handleNotification: async (n) => {
    const show = alertsInForeground(n.request.content.data as Partial<PushData> | undefined);
    return { shouldShowBanner: show, shouldShowList: show, shouldPlaySound: show, shouldSetBadge: false };
  },
});

/** EAS project id: app.json extra.eas.projectId (set by `eas init`) or EXPO_PUBLIC_EAS_PROJECT_ID. */
function projectId(): string | undefined {
  const extra = Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined;
  return extra?.eas?.projectId ?? Constants.easConfig?.projectId ?? process.env.EXPO_PUBLIC_EAS_PROJECT_ID;
}

/** Android channel for trip updates ("driver on the way", "driver is here", "delivered"). */
async function setupChannels(s: Strings) {
  if (Platform.OS !== 'android') return;
  await Notifications.setNotificationChannelAsync('trips', {
    name: s.channelTrips, importance: Notifications.AndroidImportance.HIGH, sound: 'default', vibrationPattern: [0, 250, 150, 250],
  });
}

export type PushState = 'unsupported' | 'denied' | 'registered' | 'error';

/** Ask for permission, get this device's Expo push token and register it with the API. */
export async function registerForPush(api: TransPoClient, s: Strings): Promise<{ state: PushState; token?: string }> {
  if (api.demo || Platform.OS === 'web' || !Device.isDevice) return { state: 'unsupported' };
  await setupChannels(s);
  let perm = await Notifications.getPermissionsAsync();
  if (!perm.granted && perm.canAskAgain) perm = await Notifications.requestPermissionsAsync();
  if (!perm.granted) return { state: 'denied' };
  const id = projectId();
  if (!id) {
    console.warn('Push notifications need an EAS project id (run `eas init` or set EXPO_PUBLIC_EAS_PROJECT_ID).');
    return { state: 'error' };
  }
  const token = (await Notifications.getExpoPushTokenAsync({ projectId: id })).data;
  await api.registerPushToken(token, Platform.OS === 'ios' ? 'ios' : 'android');
  return { state: 'registered', token };
}

/**
 * Registers for push once signed in, re-registers when the OS rotates the token, and calls
 * `onTap` when the rider opens a notification (including the one that launched the app).
 */
export function usePush(api: TransPoClient, s: Strings, signedIn: boolean, onTap: (d: PushData) => void): PushState | undefined {
  const [state, setState] = useState<PushState>();
  const tap = useRef(onTap);
  tap.current = onTap;

  useEffect(() => {
    if (!signedIn) return;
    const run = () => registerForPush(api, s).then((r) => setState(r.state)).catch(() => setState('error'));
    void run();
    // Asking for the Expo token fires this listener on iOS too, so react only to a token we haven't seen:
    // re-registering on every event looped forever (thousands of POST /v1/push-tokens a minute).
    let lastDeviceToken: string | undefined;
    const sub = Notifications.addPushTokenListener((t) => {
      const value = typeof t.data === 'string' ? t.data : JSON.stringify(t.data);
      if (value === lastDeviceToken) return;
      const first = lastDeviceToken === undefined;
      lastDeviceToken = value;
      if (!first) void run(); // the first event is the token run() just registered
    });
    return () => sub.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, signedIn]);

  useEffect(() => {
    if (Platform.OS === 'web') return;
    const handle = (r: Notifications.NotificationResponse | null) => {
      const data = r?.notification.request.content.data as PushData | undefined;
      if (data?.type) tap.current(data);
    };
    handle(Notifications.getLastNotificationResponse());
    const sub = Notifications.addNotificationResponseReceivedListener(handle);
    return () => sub.remove();
  }, []);

  return state;
}
