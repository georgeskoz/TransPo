import { Platform, Vibration } from 'react-native';
import * as Notifications from 'expo-notifications';
import { RING_VOLUME, deviceSettings, type RingTone } from './device-settings';
import { createAudioPlayer, setAudioModeAsync, type AudioPlayer } from 'expo-audio';

/**
 * New job offer: a loud ring that loops, with vibration, until the driver answers, the offer is
 * withdrawn, or it expires. Played through the media player (expo-audio) so it rings even with the
 * iPhone's silent switch on, and keeps ringing in the background while the app is alive (it is,
 * when online: background location). A closed app gets the push, with the same sound (push.ts).
 */
const VIBRATE = [0, 700, 400, 700, 400];

/* eslint-disable @typescript-eslint/no-require-imports */
const FILES: Record<RingTone, number> = {
  classic: require('../assets/sounds/offer_ring.wav'),
  bells: require('../assets/sounds/offer_ring_bells.wav'),
  digital: require('../assets/sounds/offer_ring_digital.wav'),
  melody: require('../assets/sounds/offer_ring_melody.wav'),
};
/* eslint-enable @typescript-eslint/no-require-imports */

let player: AudioPlayer | null = null;
let playerTone: RingTone | undefined;
let stopTimer: ReturnType<typeof setTimeout> | null = null;
let keepAlive: ReturnType<typeof setInterval> | null = null;
/** Goes up at every start and stop, so a start still loading when the ring is stopped never plays. */
let ringId = 0;

let previewing = false;

export const isOfferRinging = () => stopTimer != null;

function getPlayer(tone: RingTone): AudioPlayer {
  if (!player || playerTone !== tone) {
    player?.remove();
    // An unknown tone (saved by another version of the app) rings as the classic one.
    player = createAudioPlayer(FILES[tone] ?? FILES.classic);
    player.loop = true;
    playerTone = tone;
  }
  return player;
}

export function startOfferRing(expiresAt: number, tone: RingTone = deviceSettings().ringTone) {
  stopOfferRing();
  if (Platform.OS === 'web') return;
  const id = ringId;
  const set = deviceSettings();
  if (set.vibrate) Vibration.vibrate(VIBRATE, true);
  void (async () => {
    try {
      await setAudioModeAsync({ playsInSilentMode: true, shouldPlayInBackground: true, interruptionMode: 'duckOthers' });
      const p = getPlayer(tone);
      p.volume = RING_VOLUME[set.ringVolume];
      await p.seekTo(0);
      if (id !== ringId) return;
      p.play();
      // Another sound (the push, a navigation voice, a call) can pause the player: ring again until the offer ends.
      keepAlive = setInterval(() => { try { if (!p.playing) p.play(); } catch { /* released */ } }, 1000);
    } catch (e) { console.warn('offer ring failed', e); }
  })();
  stopTimer = setTimeout(stopOfferRing, Math.max(1000, expiresAt - Date.now()));
}

/** Settings > Sounds: a few seconds of one tone, at the volume set now. Never over a real offer. */
export function previewOfferRing(tone: RingTone) {
  if (!isOfferRinging() || previewing) { startOfferRing(Date.now() + 4000, tone); previewing = true; }
}
/** Leaving Settings > Sounds. */
export function stopPreview() { if (previewing) stopOfferRing(); }

export function stopOfferRing() {
  ringId++;
  previewing = false;
  const was = isOfferRinging();
  if (stopTimer) clearTimeout(stopTimer);
  if (keepAlive) clearInterval(keepAlive);
  stopTimer = null;
  keepAlive = null;
  if (Platform.OS === 'web') return;
  Vibration.cancel();
  try { player?.pause(); } catch { /* not loaded */ }
  if (was) void clearOfferPushes();
}

/** The offer is over: take its push (and the push's own long ring) off the phone too. */
async function clearOfferPushes() {
  try {
    for (const n of await Notifications.getPresentedNotificationsAsync()) {
      if ((n.request.content.data as { type?: string } | undefined)?.type === 'offer') await Notifications.dismissNotificationAsync(n.request.identifier);
    }
  } catch { /* nothing to clear */ }
}
