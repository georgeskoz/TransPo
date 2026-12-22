import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { ApiError, createClient, t, type Account, type DriverMode, type DriverProfile, type Locale, type Strings, type TransPoClient } from '@transpo/client';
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
}

const DriverContext = createContext<Ctx | null>(null);

export function DriverProvider({ children }: { children: React.ReactNode }) {
  const [account, setAccount] = useState<Account | null>();
  const [driver, setDriver] = useState<DriverProfile | null>();
  const api = useMemo(() => createClient({
    baseUrl: process.env.EXPO_PUBLIC_API_URL,
    role: 'driver',
    store: deviceStore('transpo.driver.session'),
    onSignedOut: () => { setAccount(null); setDriver(undefined); },
  }), []);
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
    try {
      setDriver(await api.getDriver());
    } catch (e) {
      if (e instanceof ApiError && e.code === 'driver_not_found') setDriver(null);
      else throw e;
    }
  }, [api, syncAccount]);
  useEffect(() => { refresh().catch(() => undefined); }, [refresh]);
  const setup = useAccountSetup(api, account, 'driver', MARKET);

  // Push: offers and cancellations while the app is closed. Tapping one opens the home tab,
  // where the live socket shows the offer again.
  const pushState = usePush(api, t(locale), !!account, () => { try { router.navigate('/'); } catch { /* not mounted yet */ } });

  const value = useMemo<Ctx>(() => ({
    locale, setLocale, s: t(locale), api, geo, account, setAccount, setup, driver, refresh, setDriver,
    signOut: async () => { await stopTracking(); await api.auth.signOut(); },
    pushState, workMode, setWorkMode, goOnlineAs, setGoOnlineAs, keepAwake, setKeepAwake,
  }), [locale, api, geo, account, setup, driver, refresh, pushState, workMode, setWorkMode, goOnlineAs, keepAwake, setKeepAwake]);
  return <DriverContext.Provider value={value}>{children}</DriverContext.Provider>;
}

export function useDriver(): Ctx {
  const ctx = useContext(DriverContext);
  if (!ctx) throw new Error('useDriver outside DriverProvider');
  return ctx;
}
