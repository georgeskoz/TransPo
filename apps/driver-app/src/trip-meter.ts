import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { addFixes, isPaused, meterReading, pauseMeter, periodKeyAt, resumeMeter, startMeter, type MeterPause, type MeterReading, type MeterState, type TariffProfile } from '@transpo/pricing';
import type { LiveClientMessage, LocationFix } from '@transpo/client';

/**
 * The taxi meter for the trip in progress. It starts when the driver taps "Start trip", counts
 * distance and waiting time from every GPS fix (the background task feeds it too, so it keeps
 * running with the screen off or the app in the background), and its reading is sent at drop-off.
 * The API checks that reading against its own GPS trail (see checkMeter in @transpo/pricing).
 *
 * State is saved on the phone, so an app restart or a headless background wake carries on.
 */
const KEY = 'transpo.driver.meter';

interface Saved { trip_id: string; meter: MeterState }

let current: Saved | null = null;
let loaded: Promise<void> | null = null;
let lastSave = 0;
const listeners = new Set<(s: Saved | null) => void>();

async function readStore(): Promise<string | null> {
  return Platform.OS === 'web' ? globalThis.localStorage?.getItem(KEY) ?? null : SecureStore.getItemAsync(KEY);
}
async function writeStore(v: Saved | null) {
  if (Platform.OS === 'web') {
    if (v) globalThis.localStorage?.setItem(KEY, JSON.stringify(v)); else globalThis.localStorage?.removeItem(KEY);
  } else if (v) await SecureStore.setItemAsync(KEY, JSON.stringify(v));
  else await SecureStore.deleteItemAsync(KEY);
}

function ensureLoaded() {
  loaded ??= readStore().then((raw) => {
    try { if (raw && !current) current = JSON.parse(raw) as Saved; } catch { /* corrupt: start fresh */ }
  }).catch(() => undefined);
  return loaded;
}

function emit() { listeners.forEach((l) => l(current)); }

/** Which tariff period a fix falls in (CTQ: day / night), once the trip's rates are known. */
let periods: { trip_id: string; periodAt: (at: number) => string } | null = null;

/** The trip's tariffs for every period: from then on, distance and waiting are counted per period. */
export function setTripMeterPeriods(tripId: string, tariffs: TariffProfile[], timeZone: string, booked: TariffProfile) {
  periods = tariffs.length > 1 ? { trip_id: tripId, periodAt: periodKeyAt(tariffs, timeZone, booked) } : null;
}

/** The live connection, to show the rider the running meter. Set by the live dispatch hook. */
let relay: ((m: LiveClientMessage) => void) | null = null;
let lastRelay = 0;
export function setMeterRelay(fn: ((m: LiveClientMessage) => void) | null) { relay = fn; }
let lastPaused = false;
/** Sends the running meter to the rider, at most every 10 s (the API passes it on); a pause or resume goes at once. */
export function relayTripMeter(tripId: string, r: MeterReading, fareCents: number, paused = false) {
  const now = Date.now();
  if (!relay || (now - lastRelay < 10_000 && paused === lastPaused)) return;
  lastRelay = now;
  lastPaused = paused;
  relay({ type: 'meter', trip_id: tripId, distance_m: Math.round(r.distance_m), wait_seconds: Math.round(r.wait_seconds), fare_cents: fareCents, ...(paused ? { paused: true } : {}) });
}

async function save(force = false) {
  const now = Date.now();
  if (!force && now - lastSave < 5_000) return;
  lastSave = now;
  try { await writeStore(current); } catch { /* keep running in memory */ }
}

/** Starts (or, for the same trip, keeps) the meter. `at`: when the trip started, epoch ms. */
export async function startTripMeter(tripId: string, at = Date.now()) {
  await ensureLoaded();
  if (current?.trip_id === tripId) return;
  current = { trip_id: tripId, meter: startMeter(at) };
  emit();
  await save(true);
}

/** GPS fixes from any source (background task, foreground watch). No-op when no meter runs. */
export async function feedTripMeter(fixes: LocationFix[]) {
  await ensureLoaded();
  if (!current || !fixes.length) return;
  const periodAt = periods?.trip_id === current.trip_id ? periods.periodAt : undefined;
  const next = addFixes(current.meter, fixes.map((f) => ({ lat: f.lat, lng: f.lng, at: f.timestamp ?? Date.now(), accuracy_m: f.accuracy_m })), periodAt);
  if (next.last?.at === current.meter.last?.at) return;
  current = { ...current, meter: next };
  emit();
  await save();
}

/**
 * Pause / resume (the driver's button): while paused, neither distance nor waiting is counted,
 * e.g. a breakdown or a stop the passenger should not pay for. The pauses go to the API at drop-off.
 */
export async function setTripMeterPaused(tripId: string, paused: boolean) {
  await ensureLoaded();
  if (current?.trip_id !== tripId) return;
  const now = Date.now();
  current = { ...current, meter: paused ? pauseMeter(current.meter, now) : resumeMeter(current.meter, now) };
  emit();
  await save(true);
}

/** The pauses of the trip's meter, sent with the drop-off. */
export async function tripMeterPauses(tripId: string): Promise<MeterPause[]> {
  await ensureLoaded();
  return current?.trip_id === tripId ? current.meter.pauses ?? [] : [];
}

/** The reading to send at drop-off (null when this phone did not run the meter for that trip). */
export async function tripMeterReading(tripId: string): Promise<MeterReading | null> {
  await ensureLoaded();
  return current?.trip_id === tripId ? meterReading(current.meter) : null;
}

/** After a successful drop-off (or a cancelled trip). */
export async function clearTripMeter(tripId: string) {
  await ensureLoaded();
  if (current?.trip_id !== tripId) return;
  current = null;
  emit();
  await save(true);
}

/** Live reading for the screen. Calls back at once with the current state. */
export function watchTripMeter(cb: (s: { trip_id: string; meter: MeterReading; by_period?: Record<string, MeterReading>; paused: boolean } | null) => void): () => void {
  const l = (s: Saved | null) => cb(s ? { trip_id: s.trip_id, meter: meterReading(s.meter), by_period: s.meter.by_period, paused: isPaused(s.meter) } : null);
  listeners.add(l);
  void ensureLoaded().then(() => l(current));
  return () => { listeners.delete(l); };
}
