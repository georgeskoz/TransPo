import { Platform, Vibration } from 'react-native';
import * as Notifications from 'expo-notifications';
import { OFFER_CHANNEL, OFFER_SOUND } from './push';

/** How often the ring repeats while the offer is on screen (the sound lasts about 2 s). */
const RING_EVERY_MS = 3000;
const VIBRATE = [0, 600, 300, 600, 300, 600];

let timer: ReturnType<typeof setInterval> | null = null;
let stopAt = 0;
const shown: string[] = [];

async function ringOnce(title: string) {
  try {
    // A local notification is the only way to play the bundled sound without an audio module.
    // The handler in push.ts plays it with no banner (the offer card is already on screen).
    const id = await Notifications.scheduleNotificationAsync({
      content: { title, sound: OFFER_SOUND, data: { ring: true }, interruptionLevel: 'timeSensitive' },
      trigger: Platform.OS === 'android' ? { channelId: OFFER_CHANNEL } : null,
    });
    shown.push(id);
  } catch { /* notifications refused: the vibration still goes */ }
}

/**
 * New offer on screen: ring and vibrate, repeating until the driver answers, the offer goes away,
 * or it expires. Safe to call again for the next offer.
 */
export function startOfferRing(title: string, expiresAt: number) {
  stopOfferRing();
  if (Platform.OS === 'web') return;
  stopAt = expiresAt;
  Vibration.vibrate(VIBRATE, true);
  void ringOnce(title);
  timer = setInterval(() => {
    if (Date.now() >= stopAt) { stopOfferRing(); return; }
    void ringOnce(title);
  }, RING_EVERY_MS);
}

export function stopOfferRing() {
  if (timer) clearInterval(timer);
  timer = null;
  if (Platform.OS !== 'web') {
    Vibration.cancel();
    // Only the ring's own notifications leave the tray.
    for (const id of shown.splice(0)) void Notifications.dismissNotificationAsync(id).catch(() => undefined);
  }
}
