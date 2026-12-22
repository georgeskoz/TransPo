import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { ApiError, createClient, createGoOffline, freshProfile, t, type Account, type DriverMode, type DriverProfile, type GoOffline, type Locale, type Strings, type TransPoClient } from '@transpo/client';
import { router } from 'expo-router';
import { deviceStore, localeStore, valueStore } from './session-store';
import { usePush, type PushState } from './push';
import { stopTracking } from './background-location';
import { useAccountSetup, useLocaleChoice, type AccountSetup } from '@transpo/ui';
import { createGeoProvider, type GeoProvider } from '@transpo/geo';

/** The driver's market, for which legal documents apply (CA-QC: Pro Taxi documents and driver contract). */
export const MARKET = process.env.EXPO_PUBLIC_MARKET || 'CA-QC';

interface Ctx {
  locale: Locale;
  setLocale: (l: Locale) => void;
  s: Strings;
  api: TransPoClient;
  /** Routes and map images for in-app navigation, through the TransPo API (no maps key in the app). */
  geo: GeoProvider;
  /** undefined while loading, null when signed out. */
  account: Account | null | undefined;
  setAccount: (a: Account | null) => void;
  /** Sign-up still to do: legal name, confirmed email, or legal documents to accept. */
  setup: AccountSetup;
  /** undefined while loading, null when this account has no driver profile yet. */
  driver: DriverProfile | null | undefined;
  refresh: () => Promise<void>;
  /** Re-reads what staff can change (approval, taxi access, driver ID, photo). Never throws. */
  syncDriver: () => Promise<void>;
  setDriver: (d: DriverProfile) => void;
  signOut: () => Promise<void>;
  /** Whether offers can reach this phone while the app is closed. */
  pushState: PushState | undefined;
  /** Kind of work picked in Preferences (or last used): what "GO" goes online as. Kept on this phone. */
  workMode: Exclude<DriverMode, 'offline'> | undefined;
  setWorkMode: (m: Exclude<DriverMode, 'offline'>) => void;
  /** Set when an inspection opened by "GO" was just certified: Home then goes online as this, and clears it. */
  goOnlineAs: Exclude<DriverMode, 'offline'> | undefined;
  setGoOnlineAs: (m: Exclude<DriverMode, 'offline'> | undefined) => void;
  /** Preferences: the screen stays on while online (default). Kept on this phone. */
  keepAwake: boolean;
  setKeepAwake: (on: boolean) => void;
  /** "Go offline": offline on this phone at once, sent again until the server has it. */
  offline: GoOffline;
  /** Offline here, but the server hasn't confirmed yet (it can't be reached). */
  offlinePending: boolean;
}

const DriverContext = createContext<Ctx | null>(null);

export function DriverProvider({ children }: { children: React.ReactNode }) {
  const [account, setAccount] = useState<Account | null>();
  const [profile, setDriver] = useState<DriverProfile | null>();
  const [offlinePending, setOfflinePending] = useState(false);
  const offlineRef = useRef<GoOffline | null>(null);
  const api = useMemo(() => createClient({
    baseUrl: process.env.EXPO_PUBLIC_API_URL,
    role: 'driver',
    store: deviceStore('transpo.driver.session'),
    onSignedOut: () => { void offlineRef.current?.cancel(); setAccount(null); setDriver(undefined); },
  }), []);
  const offline = useMemo(() => {
    const store = valueStore('transpo.driver.go-offline');
    return createGoOffline({
      send: async () => { await api.setMode('offline'); setDriver((d) => (d ? { ...d, active_mode: 'offline' } : d)); },
      load: store.load, save: store.save, onPending: setOfflinePending,
    });
  }, [api]);
  offlineRef.current = offline;
  // The driver asked to go offline: that is what every screen shows, whatever the server still has.
  const driver = useMemo(() => (profile && offlinePending ? { ...profile, active_mode: 'offline' as const } : profile), [profile, offlinePending]);
  const langStore = useMemo(() => localeStore('transpo.driver.lang'), []);
  const workStore = useMemo(() => valueStore('transpo.driver.work'), []);
  const [workMode, setWorkModeState] = useState<Exclude<DriverMode, 'offline'>>();
  useEffect(() => {
    workStore.load().then((v) => { if (v === 'taxi' || v === 'parcel' || v === 'both') setWorkModeState((x) => x ?? v); }).catch(() => undefined);
  }, [workStore]);
  const setWorkMode = useCallback((m: Exclude<DriverMode, 'offline'>) => { setWorkModeState(m); void workStore.save(m).catch(() => undefined); }, [workStore]);
  const [goOnlineAs, setGoOnlineAs] = useState<Exclude<DriverMode, 'offline'>>();
  const awakeStore = useMemo(() => valueStore('transpo.driver.keepawake'), []);
  const [keepAwake, setKeepAwakeState] = useState(true);
  useEffect(() => { awakeStore.load().then((v) => { if (v === 'off') setKeepAwakeState(false); }).catch(() => undefined); }, [awakeStore]);
  const setKeepAwake = useCallback((on: boolean) => { setKeepAwakeState(on); void awakeStore.save(on ? 'on' : 'off').catch(() => undefined); }, [awakeStore]);
  const geo = useMemo(() => createGeoProvider({
    provider: process.env.EXPO_PUBLIC_API_URL ? 'api' : process.env.EXPO_PUBLIC_MAP_PROVIDER,
    apiUrl: process.env.EXPO_PUBLIC_API_URL,
    attribution: process.env.EXPO_PUBLIC_MAP_ATTRIBUTION ?? 'Google',
  }), []);
  const { locale, choose: setLocale, syncAccount } = useLocaleChoice(api, langStore, setAccount);

  /** Loads the session, then the driver profile (null if the driver has not created one). */
  const refresh = useCallback(async () => {
    const session = await api.auth.restore();
    setAccount(session?.user ?? null);
    if (!session) return;
    const user = await syncAccount(session.user); // the language picked on this phone wins
    if (user) setAccount(user);
    await offline.resume();
    try {
      setDriver(await api.getDriver());
    } catch (e) {
      if (e instanceof ApiError && e.code === 'driver_not_found') setDriver(null);
      else throw e;
    }
  }, [api, syncAccount, offline]);
  useEffect(() => { refresh().catch(() => undefined); }, [refresh]);

  // Staff approve, suspend or change a driver while the app is open: re-read the profile when the app comes
  // back on screen, and every 10 s while the account waits for approval.
  const syncDriver = useCallback(async () => {
    const d = await api.getDriver().catch(() => undefined);
    if (d) setDriver((old) => freshProfile(old, d));
  }, [api]);
  const hasDriver = !!profile;
  const waiting = !!profile && profile.status !== 'approved';
  useEffect(() => {
    if (!hasDriver || api.demo) return;
    const sub = AppState.addEventListener('change', (next) => { if (next === 'active') void syncDriver(); });
    const t = waiting ? setInterval(() => { if (AppState.currentState === 'active') void syncDriver(); }, 10_000) : undefined;
    return () => { sub.remove(); clearInterval(t); };
  }, [hasDriver, waiting, api, syncDriver]);
  const setup = useAccountSetup(api, account, 'driver', MARKET);

  // Push: offers and cancellations while the app is closed. Tapping one opens the home tab,
  // where the live socket shows the offer again.
  const pushState = usePush(api, t(locale), !!account, () => { try { router.navigate('/'); } catch { /* not mounted yet */ } });

  const value = useMemo<Ctx>(() => ({
    locale, setLocale, s: t(locale), api, geo, account, setAccount, setup, driver, refresh, syncDriver, setDriver,
    signOut: async () => { await stopTracking(); await api.auth.signOut(); },
    pushState, workMode, setWorkMode, goOnlineAs, setGoOnlineAs, keepAwake, setKeepAwake, offline, offlinePending,
  }), [locale, api, geo, account, setup, driver, refresh, syncDriver, pushState, workMode, setWorkMode, goOnlineAs, keepAwake, setKeepAwake, offline, offlinePending]);
  return <DriverContext.Provider value={value}>{children}</DriverContext.Provider>;
}

export function useDriver(): Ctx {
  const ctx = useContext(DriverContext);
  if (!ctx) throw new Error('useDriver outside DriverProvider');
  return ctx;
}
