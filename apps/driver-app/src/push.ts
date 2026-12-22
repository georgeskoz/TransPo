import { useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';
import Constants from 'expo-constants';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import type { Strings, TransPoClient } from '@transpo/client';
import { isOfferRinging } from './offer-ring';

/** What the API puts in `data` (see apps/api/src/push.ts). */
export type PushData =
  | { type: 'offer'; trip_id: string; expires_at: number }
  | { type: 'trip'; trip_id: string; status: string };

// While the app is open the live socket already shows offers and trip changes on screen, so most
// pushes that arrive in the foreground stay silent. An offer push still rings and shows: the server
// only sends one when it thinks the app is not on screen, so the socket may not have shown it. No sound
// when the app is already ringing for it.
Notifications.setNotificationHandler({
  handleNotification: async (n) => {
    const offer = (n.request.content.data as { type?: string } | undefined)?.type === 'offer';
    return { shouldShowBanner: offer, shouldShowList: offer, shouldPlaySound: offer && !isOfferRinging(), shouldSetBadge: false };
  },
});

/** Offer sound file (bundled by the expo-notifications plugin, see app.json) and its Android channel. */
export const OFFER_SOUND = 'offer_ring.wav';
export const OFFER_CHANNEL = 'offer_ring';

/** EAS project id: app.json extra.eas.projectId (set by `eas init`) or EXPO_PUBLIC_EAS_PROJECT_ID. */
function projectId(): string | undefined {
  const extra = Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined;
  return extra?.eas?.projectId ?? Constants.easConfig?.projectId ?? process.env.EXPO_PUBLIC_EAS_PROJECT_ID;
}

/** Android channels: offers ring loudly (they expire in seconds); trip updates are ordinary. */
async function setupChannels(s: Strings) {
  if (Platform.OS !== 'android') return;
  // A channel's sound can't change once created, so the ringing offer sound has its own channel.
  await Notifications.setNotificationChannelAsync(OFFER_CHANNEL, {
    name: s.channelOffers, importance: Notifications.AndroidImportance.MAX, sound: OFFER_SOUND,
    vibrationPattern: [0, 600, 300, 600, 300, 600], enableVibrate: true,
    lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
    audioAttributes: { usage: Notifications.AndroidAudioUsage.NOTIFICATION_RINGTONE, contentType: Notifications.AndroidAudioContentType.SONIFICATION },
  });
  await Notifications.setNotificationChannelAsync('offers', {
    name: s.channelOffers, importance: Notifications.AndroidImportance.MAX, sound: 'default',
    vibrationPattern: [0, 400, 200, 400], lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
  });
  await Notifications.setNotificationChannelAsync('trips', { name: s.channelTrips, importance: Notifications.AndroidImportance.HIGH, sound: 'default' });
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
 * `onTap` when the driver opens a notification (including the one that launched the app).
 */
export function usePush(api: TransPoClient, s: Strings, signedIn: boolean, onTap: (d: PushData) => void): PushState | undefined {
  const [state, setState] = useState<PushState>();
  const tap = useRef(onTap);
  tap.current = onTap;

  useEffect(() => {
    if (!signedIn) return;
    const run = () => registerForPush(api, s).then((r) => setState(r.state)).catch(() => setState('error'));
    void run();
    // Asking for the Expo token fires this listener with the same device token on every call, so
    // re-register only when the OS hands out a different one (otherwise it loops without end).
    let last: string | undefined;
    void Notifications.getDevicePushTokenAsync().then((t) => { last = String(t.data); }).catch(() => undefined);
    const sub = Notifications.addPushTokenListener((t) => {
      const next = String(t.data);
      if (next === last) return;
      last = next;
      void run();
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
