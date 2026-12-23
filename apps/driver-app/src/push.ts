import { useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';
import Constants from 'expo-constants';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import type { Strings, TransPoClient } from '@transpo/client';
import { RING_TONES, deviceSettings, useDeviceSettings, type RingTone } from './device-settings';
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

/** Offer sound of a ring tone: the file bundled by the expo-notifications plugin (app.json) is <name>.wav, its Android channel <name>. */
const offerSound = (tone: RingTone) => (tone === 'classic' ? 'offer_ring' as const : `offer_ring_${tone}` as const);

/** EAS project id: app.json extra.eas.projectId (set by `eas init`) or EXPO_PUBLIC_EAS_PROJECT_ID. */
function projectId(): string | undefined {
  const extra = Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined;
  return extra?.eas?.projectId ?? Constants.easConfig?.projectId ?? process.env.EXPO_PUBLIC_EAS_PROJECT_ID;
}

/** Android channels: offers ring loudly (they expire in seconds); trip updates are ordinary. */
async function setupChannels(s: Strings) {
  if (Platform.OS !== 'android') return;
  // A channel's sound can't change once created, so each ring tone has its own channel.
  for (const tone of RING_TONES) {
    await Notifications.setNotificationChannelAsync(offerSound(tone), {
      name: tone === 'classic' ? s.channelOffers : `${s.channelOffers} (${s.settings.tones[tone]})`,
      importance: Notifications.AndroidImportance.MAX, sound: `${offerSound(tone)}.wav`,
      vibrationPattern: [0, 600, 300, 600, 300, 600], enableVibrate: true,
      lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
      audioAttributes: { usage: Notifications.AndroidAudioUsage.NOTIFICATION_RINGTONE, contentType: Notifications.AndroidAudioContentType.SONIFICATION },
    });
  }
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
  await api.registerPushToken(token, Platform.OS === 'ios' ? 'ios' : 'android', offerSound(deviceSettings().ringTone));
  return { state: 'registered', token };
}

/**
 * Registers for push once signed in, re-registers when the OS rotates the token and
 * again when another ring tone is picked (the server sends offers with it), and calls
 * `onTap` when the driver opens a notification (including the one that launched the app).
 */
export function usePush(api: TransPoClient, s: Strings, signedIn: boolean, onTap: (d: PushData) => void): PushState | undefined {
  const [state, setState] = useState<PushState>();
  const { ringTone } = useDeviceSettings();
  const tap = useRef(onTap);
  tap.current = onTap;
  // One registration at a time, so the last ring tone picked is the one the server keeps.
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  useEffect(() => {
    if (!signedIn) return;
    const run = () => {
      queue.current = queue.current.then(() => registerForPush(api, s)).then((r) => setState(r.state))
        .catch(() => setState((old) => (old === 'registered' ? old : 'error')));
    };
    run();
    // Asking for the Expo token fires this listener with the same device token on every call, so
    // re-register only when the OS hands out a different one (otherwise it loops without end).
    let last: string | undefined;
    void Notifications.getDevicePushTokenAsync().then((t) => { last = String(t.data); }).catch(() => undefined);
    const sub = Notifications.addPushTokenListener((t) => {
      const next = String(t.data);
      if (next === last) return;
      last = next;
      run();
    });
    return () => sub.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, signedIn, ringTone]);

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
