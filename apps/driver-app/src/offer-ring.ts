import { Platform, Vibration } from 'react-native';
import { createAudioPlayer, setAudioModeAsync, type AudioPlayer } from 'expo-audio';

/**
 * New job offer: a loud ring that loops, with vibration, until the driver answers, the offer is
 * withdrawn, or it expires. Played through the media player (expo-audio) so it rings even with the
 * iPhone's silent switch on, and keeps ringing in the background while the app is alive (it is,
 * when online: background location). A closed app gets the push, with the same sound (push.ts).
 */
const VIBRATE = [0, 700, 400, 700, 400];

let player: AudioPlayer | null = null;
let stopTimer: ReturnType<typeof setTimeout> | null = null;

function getPlayer(): AudioPlayer {
  if (!player) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    player = createAudioPlayer(require('../assets/sounds/offer_ring.wav'));
    player.loop = true;
    player.volume = 1;
  }
  return player;
}

export function startOfferRing(expiresAt: number) {
  stopOfferRing();
  if (Platform.OS === 'web') return;
  Vibration.vibrate(VIBRATE, true);
  void (async () => {
    try {
      await setAudioModeAsync({ playsInSilentMode: true, shouldPlayInBackground: true, interruptionMode: 'duckOthers' });
      const p = getPlayer();
      await p.seekTo(0);
      p.play();
    } catch (e) { console.warn('offer ring failed', e); }
  })();
  stopTimer = setTimeout(stopOfferRing, Math.max(1000, expiresAt - Date.now()));
}

export function stopOfferRing() {
  if (stopTimer) clearTimeout(stopTimer);
  stopTimer = null;
  if (Platform.OS === 'web') return;
  Vibration.cancel();
  try { player?.pause(); } catch { /* not loaded */ }
}
