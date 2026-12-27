import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { applyTripMessage, createClient, demoBrand, driverCancelled, driverCancelText, isActive, mergeTrail, t, type Account, type Brand, type LiveTrip, type Locale, type RiderCancelReason, type Strings, type Trip, type TransPoClient } from '@transpo/client';
import { router } from 'expo-router';
import { Alert, AppState } from 'react-native';
import { deviceStore, localeStore } from './session-store';
import { usePush, type PushState } from './push';
import { createGeoProvider, type GeoProvider } from '@transpo/geo';
import { useAccountSetup, useLocaleChoice, type AccountSetup } from '@transpo/ui';

type SavedTrip = Trip & { summary: string };

interface Ctx {
  locale: Locale;
  setLocale: (l: Locale) => void;
  s: Strings;
  api: TransPoClient;
  /** Address search, reverse geocoding, routes and base map. Demo gazetteer when no key is set. */
  geo: GeoProvider;
  /** undefined while the stored session is loading, null when signed out. */
  account: Account | null | undefined;
  setAccount: (a: Account | null) => void;
  reloadAccount: () => Promise<void>;
  /** Sign-up still to do: name and email, or legal documents to accept (new account or new version). */
  setup: AccountSetup;
  signOut: () => Promise<void>;

  addTrip: (t: SavedTrip) => void;
  trips: SavedTrip[];
  /** Live status of trips by id, fed by the websocket (simulated in demo mode). */
  live: Record<string, LiveTrip & { eta_sec?: number | null }>;
  liveConnected: boolean;
  cancelTrip: (id: string, reason: RiderCancelReason, note?: string) => Promise<void>;
  /** Late driver: give the trip to another driver (no fee). */
  newDriver: (id: string) => Promise<void>;
  /** Booked ride: move it to another pickup time. */
  reschedule: (id: string, at: string) => Promise<void>;
  /** Taxi: new destination, also during the ride (the trip then carries the new estimate). */
  changeDestination: (id: string, to: { lat: number; lng: number; label: string }) => Promise<void>;
  /** Taxi: one more stop, also during the ride; the destination stays. */
  addStop: (id: string, stop: { lat: number; lng: number; label: string }) => Promise<void>;
  /** Load the driver's path so far (after opening the app mid-trip). */
  loadTrail: (id: string) => Promise<void>;
  /** Ended rides the rider closed (receipt seen, rated or skipped): not shown again on the Ride tab. */
  dismissed: string[];
  dismissTrip: (id: string) => void;
  pushState: PushState | undefined;
  /** The market's brand: Pro Taxi (powered by TransPo) in Quebec, TransPo elsewhere. */
  brand: Brand;
  /** Switch the brand to the market of a pickup point (or a quote's brand). */
  setBrand: (b: Brand) => void;
  brandAt: (at: { lat: number; lng: number }) => void;
}

const AppContext = createContext<Ctx | null>(null);

/**
 * EXPO_PUBLIC_API_URL points at the TransPo API; leave it unset for demo mode.
 * Maps: EXPO_PUBLIC_MAP_PROVIDER = google | mapbox, with EXPO_PUBLIC_GOOGLE_MAPS_KEY or EXPO_PUBLIC_MAPBOX_TOKEN.
 * Without a key the app uses the built-in demo places and a schematic map.
 * EXPO_PUBLIC_MARKET: the market shown before a pickup is chosen (default CA-QC, the launch market:
 * Pro Taxi). The brand then follows the pickup's market.
 */
export const MARKET = process.env.EXPO_PUBLIC_MARKET || 'CA-QC';

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [trips, setTrips] = useState<SavedTrip[]>([]);
  const [account, setAccount] = useState<Account | null>();
  const [live, setLive] = useState<Ctx['live']>({});
  const [liveConnected, setLiveConnected] = useState(false);
  const [brand, setBrand] = useState<Brand>(() => demoBrand({ market: MARKET }));
  const api = useMemo(() => createClient({
    baseUrl: process.env.EXPO_PUBLIC_API_URL,
    role: 'rider',
    market: MARKET,
    store: deviceStore('transpo.rider.session'),
    onSignedOut: () => { setAccount(null); setTrips([]); setLive({}); },
  }), []);
  const langStore = useMemo(() => localeStore('transpo.rider.lang'), []);
  const { locale, choose: setLocale, syncAccount } = useLocaleChoice(api, langStore, setAccount);

  const geo = useMemo(() => createGeoProvider({
    provider: process.env.EXPO_PUBLIC_MAP_PROVIDER,
    // provider `api`: search, routes and map images go through the TransPo API (no key in the app).
    apiUrl: process.env.EXPO_PUBLIC_API_URL,
    attribution: process.env.EXPO_PUBLIC_MAP_ATTRIBUTION ?? 'Google',
    googleKey: process.env.EXPO_PUBLIC_GOOGLE_MAPS_KEY,
    mapboxToken: process.env.EXPO_PUBLIC_MAPBOX_TOKEN,
  }), []);

  // The brand of the app's market, from the API (the demo brand shows meanwhile).
  useEffect(() => { api.brand({ market: MARKET }).then(setBrand).catch(() => undefined); }, [api]);
  const brandAt = useCallback((at: { lat: number; lng: number }) => {
    api.brand(at).then(setBrand).catch(() => undefined);
  }, [api]);

  const reloadAccount = useCallback(async () => {
    const session = await api.auth.restore();
    setAccount(session?.user ?? null);
    const user = await syncAccount(session?.user ?? null); // the language picked on this phone wins
    if (user) setAccount(user);
  }, [api, syncAccount]);
  useEffect(() => { reloadAccount().catch(() => setAccount(null)); }, [reloadAccount]);
  const setup = useAccountSetup(api, account, 'rider', MARKET);

  // Read each open trip again: the socket may have missed the end of the ride (or a status change).
  // `known`: trips the server just sent, no need to ask for them.
  const liveRef = React.useRef(live);
  liveRef.current = live;
  const refreshOpenTrips = useCallback((known: string[] = []) => {
    if (api.demo) return;
    for (const t of Object.values(liveRef.current)) {
      if (known.includes(t.id) || !isActive(t)) continue;
      api.getTrip(t.id).then((tr) => {
        setLive((prev) => ({ ...prev, [t.id]: applyTripMessage(prev[t.id] ? [prev[t.id]!] : [], { type: 'trip', trip: tr })[0]! }));
        setTrips((prev) => prev.map((x) => (x.id === t.id ? { ...x, status: tr.status } : x)));
      }).catch(() => undefined);
    }
  }, [api]);

  // Live trip status while signed in (simulated in demo mode).
  const signedIn = !!account || api.demo;
  useEffect(() => {
    if (!signedIn) return;
    const conn = api.live('rider', {
      onConnection: setLiveConnected,
      onMessage: (m) => {
        setLive((prev) => {
          const list = applyTripMessage(Object.values(prev), m);
          const next = Object.fromEntries(list.map((x) => [x.id, { ...prev[x.id], ...x }]));
          if (m.type === 'driver_location' && next[m.trip_id]) next[m.trip_id] = { ...next[m.trip_id]!, eta_sec: m.eta_sec };
          return next;
        });
        // A trip that ended while we were disconnected is not in the hello: ask what became of it.
        if (m.type === 'hello') refreshOpenTrips(m.trips.map((x) => x.id));
        if (m.type === 'trip') setTrips((prev) => prev.map((x) => (x.id === m.trip.id ? { ...x, status: m.trip.status } : x)));
      },
    });
    return () => conn.close();
  }, [api, signedIn, refreshOpenTrips]);

  // Back from the background, the socket may have been cut without the phone noticing.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => { if (next === 'active') refreshOpenTrips(); });
    return () => sub.remove();
  }, [refreshOpenTrips]);
  // Same while looking for a driver on a weak signal: check now and then, so "Finding a driver" never sticks.
  const searching = Object.values(live).some((t) => t.status === 'requested' && !t.booked);
  useEffect(() => {
    if (!searching) return;
    const timer = setInterval(() => refreshOpenTrips(), 20_000);
    return () => clearInterval(timer);
  }, [searching, refreshOpenTrips]);
  const [dismissed, setDismissed] = useState<string[]>([]);
  const dismissTrip = useCallback((id: string) => setDismissed((d) => (d.includes(id) ? d : [...d, id])), []);

  // Push: "driver on the way", "driver is here", "delivered". Tapping one opens My trips.
  const pushState = usePush(api, t(locale), !!account, () => { try { router.navigate('/trips'); } catch { /* not mounted yet */ } });

  // The driver cancelled while the app is open: the notification says so; without notifications, an alert does.
  const cancelSeen = React.useRef<Record<string, boolean>>({});
  useEffect(() => {
    const before = cancelSeen.current;
    cancelSeen.current = Object.fromEntries(Object.values(live).map((x) => [x.id, driverCancelled(x)]));
    if (pushState === 'registered') return;
    const str = t(locale);
    for (const x of Object.values(live)) {
      if (before[x.id] === false && cancelSeen.current[x.id]) Alert.alert(str.driverCancelTitle[x.service_type], driverCancelText(x, str));
    }
  }, [live, pushState, locale]);

  const loadTrail = useCallback(async (id: string) => {
    const { points } = await api.tripPath(id);
    if (!points.length) return;
    setLive((prev) => (prev[id] ? { ...prev, [id]: { ...prev[id]!, driver_trail: mergeTrail(points, prev[id]!.driver_trail) } } : prev));
  }, [api]);

  const cancelTrip = useCallback(async (id: string, reason: RiderCancelReason, note?: string) => {
    const tr = await api.cancelTrip(id, reason, note).catch((e: unknown) => {
      refreshOpenTrips(); // refused: the trip moved on, show where it is now
      throw e;
    });
    setLive((prev) => ({ ...prev, [id]: { ...prev[id], ...tr } }));
    setTrips((prev) => prev.map((x) => (x.id === id ? { ...x, status: tr.status } : x)));
  }, [api, refreshOpenTrips]);

  const newDriver = useCallback(async (id: string) => {
    const tr = await api.newDriver(id);
    // The late driver's details and the delay go away with them.
    setLive((prev) => ({ ...prev, [id]: { ...prev[id], ...tr, delay: tr.delay, driver_cancelled: tr.driver_cancelled, driver_id: tr.driver_id, driver_location: tr.driver_location } }));
    setTrips((prev) => prev.map((x) => (x.id === id ? { ...x, status: tr.status } : x)));
  }, [api]);

  const reschedule = useCallback(async (id: string, at: string) => {
    const tr = await api.reschedule(id, at);
    setLive((prev) => ({ ...prev, [id]: { ...prev[id], ...tr } }));
  }, [api]);

  const changeDestination = useCallback(async (id: string, to: { lat: number; lng: number; label: string }) => {
    const r = await api.changeDestination(id, { lat: to.lat, lng: to.lng }, to.label);
    setLive((prev) => ({ ...prev, [id]: { ...prev[id], ...r.trip } }));
  }, [api]);

  const addStop = useCallback(async (id: string, stop: { lat: number; lng: number; label: string }) => {
    const r = await api.addStop(id, { lat: stop.lat, lng: stop.lng, address: stop.label });
    setLive((prev) => ({ ...prev, [id]: { ...prev[id], ...r.trip } }));
  }, [api]);

  const value = useMemo<Ctx>(
    () => ({
      locale, setLocale, s: t(locale), api, geo, account, setAccount, reloadAccount, setup,
      signOut: () => api.auth.signOut(),
      trips, addTrip: (x) => setTrips((prev) => [x, ...prev]), live, liveConnected, cancelTrip, newDriver, reschedule, changeDestination, addStop, loadTrail, pushState,
      brand, setBrand, brandAt, dismissed, dismissTrip,
    }),
    [locale, api, geo, account, reloadAccount, setup, trips, live, liveConnected, cancelTrip, newDriver, reschedule, changeDestination, addStop, loadTrail, pushState, brand, brandAt, dismissed, dismissTrip],
  );
  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): Ctx {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp outside AppProvider');
  return ctx;
}
