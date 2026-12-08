import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { ApiError, createClient, t, type Account, type DriverProfile, type Locale, type Strings, type TransPoClient } from '@transpo/client';
import { deviceStore } from './session-store';

interface Ctx {
  locale: Locale;
  setLocale: (l: Locale) => void;
  s: Strings;
  api: TransPoClient;
  /** undefined while loading, null when signed out. */
  account: Account | null | undefined;
  setAccount: (a: Account | null) => void;
  /** undefined while loading, null when this account has no driver profile yet. */
  driver: DriverProfile | null | undefined;
  refresh: () => Promise<void>;
  setDriver: (d: DriverProfile) => void;
  signOut: () => Promise<void>;
}

const DriverContext = createContext<Ctx | null>(null);

export function DriverProvider({ children }: { children: React.ReactNode }) {
  const [locale, setLocale] = useState<Locale>('fr');
  const [account, setAccount] = useState<Account | null>();
  const [driver, setDriver] = useState<DriverProfile | null>();
  const api = useMemo(() => createClient({
    baseUrl: process.env.EXPO_PUBLIC_API_URL,
    role: 'driver',
    store: deviceStore('transpo.driver.session'),
    onSignedOut: () => { setAccount(null); setDriver(undefined); },
  }), []);

  /** Loads the session, then the driver profile (null if the driver has not created one). */
  const refresh = useCallback(async () => {
    const session = await api.auth.restore();
    setAccount(session?.user ?? null);
    if (!session) return;
    if (session.user.locale) setLocale(session.user.locale === 'en-CA' ? 'en' : 'fr');
    try {
      setDriver(await api.getDriver());
    } catch (e) {
      if (e instanceof ApiError && e.code === 'driver_not_found') setDriver(null);
      else throw e;
    }
  }, [api]);
  useEffect(() => { refresh().catch(() => undefined); }, [refresh]);

  const value = useMemo<Ctx>(() => ({
    locale, setLocale, s: t(locale), api, account, setAccount, driver, refresh, setDriver,
    signOut: () => api.auth.signOut(),
  }), [locale, api, account, driver, refresh]);
  return <DriverContext.Provider value={value}>{children}</DriverContext.Provider>;
}

export function useDriver(): Ctx {
  const ctx = useContext(DriverContext);
  if (!ctx) throw new Error('useDriver outside DriverProvider');
  return ctx;
}
