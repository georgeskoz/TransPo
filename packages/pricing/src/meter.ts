/**
 * The taxi meter, shared by the driver app (live display, reading sent at drop-off) and the API
 * (checking that reading against the GPS trail it recorded). Same rule as a physical meter:
 * distance is charged while moving, waiting time while the car is slower than WAIT_SPEED_KMH.
 */
export const WAIT_SPEED_KMH = 15;
/** Fixes vaguer than this are skipped (their position jumps would add phantom distance). */
export const MAX_ACCURACY_M = 50;
/** A gap this long between fixes (GPS lost, app killed) is not charged as waiting. */
export const MAX_GAP_S = 300;

export interface MeterFix { lat: number; lng: number; at: number; accuracy_m?: number | null }
export interface MeterReading { distance_m: number; wait_seconds: number }
export interface MeterState extends MeterReading {
  last: MeterFix | null;
  started_at: number;
  /** Distance and waiting per tariff period (e.g. 'day' and 'night'), when the meter is given a `periodAt`. */
  by_period?: Record<string, MeterReading>;
  /**
   * Meter paused by the driver (nothing counted): each pause from..to, epoch ms; to = null while
   * it lasts. A stretch between two fixes that overlaps a pause adds neither distance nor waiting.
   */
  pauses?: MeterPause[];
}

export interface MeterPause { from: number; to: number | null }

/** True when the stretch [a, b] (epoch ms) overlaps a pause. */
export function inPause(pauses: MeterPause[] | undefined, a: number, b: number): boolean {
  return !!pauses?.some((p) => p.from < b && (p.to == null || p.to > a));
}

/** The meter is paused now. */
export function isPaused(s: Pick<MeterState, 'pauses'>): boolean {
  return !!s.pauses?.some((p) => p.to == null);
}

/** Pauses the meter at `at` (no-op when already paused). */
export function pauseMeter(s: MeterState, at: number): MeterState {
  if (isPaused(s)) return s;
  return { ...s, pauses: [...(s.pauses ?? []), { from: at, to: null }] };
}

/** Starts the meter again after a pause. */
export function resumeMeter(s: MeterState, at: number): MeterState {
  if (!isPaused(s)) return s;
  return { ...s, pauses: s.pauses!.map((p) => (p.to == null ? { from: p.from, to: Math.max(p.from, at) } : p)) };
}

/** Whole seconds the meter was paused (an open pause counts up to `now`). */
export function pausedSeconds(pauses: MeterPause[] | undefined, now = Date.now()): number {
  return Math.round((pauses ?? []).reduce((a, p) => a + Math.max(0, (p.to ?? now) - p.from), 0) / 1000);
}

function haversineM(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6_371_000, r = (x: number) => (x * Math.PI) / 180;
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function startMeter(at: number): MeterState {
  return { distance_m: 0, wait_seconds: 0, last: null, started_at: at };
}

/**
 * Adds fixes (any order) to a running meter. Fixes from before the start or already counted are ignored.
 * With `periodAt` (the tariff period in force at a time, e.g. 'day' or 'night'), each stretch is
 * also counted under the period in force when it ended, so the meter can switch rates mid-ride
 * the way a taximeter does at 23:00.
 */
export function addFixes(state: MeterState, fixes: MeterFix[], periodAt?: (at: number) => string): MeterState {
  let { distance_m, wait_seconds, last } = state;
  const by = periodAt ? { ...(state.by_period ?? {}) } : state.by_period;
  const add = (at: number, d: number, w: number) => {
    if (!periodAt || !by) return;
    const k = periodAt(at);
    const cur = by[k] ?? { distance_m: 0, wait_seconds: 0 };
    by[k] = { distance_m: cur.distance_m + d, wait_seconds: cur.wait_seconds + w };
  };
  for (const f of [...fixes].sort((a, b) => a.at - b.at)) {
    if (f.at < state.started_at || (last && f.at <= last.at)) continue;
    if (f.accuracy_m != null && f.accuracy_m > MAX_ACCURACY_M) continue;
    if (last && !inPause(state.pauses, last.at, f.at)) {
      const dt = (f.at - last.at) / 1000;
      const d = haversineM(last, f);
      if ((d / dt) * 3.6 >= WAIT_SPEED_KMH) { distance_m += d; add(f.at, d, 0); }
      else if (dt <= MAX_GAP_S) { wait_seconds += dt; add(f.at, 0, dt); }
    }
    last = f;
  }
  return { ...state, distance_m, wait_seconds, last, ...(by ? { by_period: by } : {}) };
}

/** Distance and waiting per tariff period over a list of fixes (the API's GPS trail). */
export function meterByPeriod(fixes: MeterFix[], startedAt: number, periodAt: (at: number) => string, pauses?: MeterPause[]): Record<string, MeterReading> {
  return addFixes({ ...startMeter(startedAt), ...(pauses?.length ? { pauses } : {}) }, fixes, periodAt).by_period ?? {};
}

/** Whole metres and seconds, as sent to the API. */
export function meterReading(s: MeterReading): MeterReading {
  return { distance_m: Math.round(s.distance_m), wait_seconds: Math.round(s.wait_seconds) };
}

export type MeterSource = 'device' | 'device_adjusted' | 'device_unverified' | 'trail' | 'none';

export interface CheckedMeter extends MeterReading {
  source: MeterSource;
  device: MeterReading | null;
  trail: MeterReading | null;
  elapsed_seconds: number;
}

/**
 * Decides the reading a trip is charged on. The driver's phone meter is used when the server's
 * own GPS trail backs it up; above that, it is cut down to what the trail supports.
 *  - The trail is sampled (about one point per 10 s / 20 m) and joins points in straight lines,
 *    so it reads a little short: the device may exceed it by 15% + 500 m of distance and 3 minutes
 *    of waiting before it is adjusted.
 *  - Neither can exceed the time between "start trip" and drop-off (waiting), or 130 km/h on
 *    average over that time (distance).
 */
export function checkMeter(device: MeterReading | null, trailFixes: MeterFix[], startedAt: number, endedAt: number, pauses?: MeterPause[]): CheckedMeter {
  // Paused time is never charged: it comes off the waiting allowed, and the trail skips it.
  const elapsed = Math.max(0, (endedAt - startedAt) / 1000 - pausedSeconds(pauses, endedAt));
  const maxDistance = (Math.max(0, (endedAt - startedAt) / 1000) / 3600) * 130_000;
  const trailState = trailFixes.length >= 2 ? addFixes({ ...startMeter(startedAt), ...(pauses?.length ? { pauses } : {}) }, trailFixes) : null;
  const trail = trailState ? meterReading(trailState) : null;
  const cap = (r: MeterReading, d: number, w: number) => ({ distance_m: Math.round(Math.min(r.distance_m, d)), wait_seconds: Math.round(Math.min(r.wait_seconds, w)) });

  if (!device && !trail) return { distance_m: 0, wait_seconds: 0, source: 'none', device: null, trail: null, elapsed_seconds: Math.round(elapsed) };
  if (!device) return { ...cap(trail!, maxDistance, elapsed), source: 'trail', device: null, trail, elapsed_seconds: Math.round(elapsed) };
  if (!trail) return { ...cap(device, maxDistance, elapsed), source: 'device_unverified', device, trail: null, elapsed_seconds: Math.round(elapsed) };

  const allowed = cap(device, Math.min(maxDistance, trail.distance_m * 1.15 + 500), Math.min(elapsed, trail.wait_seconds + 180));
  const adjusted = allowed.distance_m < device.distance_m || allowed.wait_seconds < device.wait_seconds;
  return { ...allowed, source: adjusted ? 'device_adjusted' : 'device', device, trail, elapsed_seconds: Math.round(elapsed) };
}
