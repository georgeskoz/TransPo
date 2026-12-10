import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { ApiError, createClient, deviceLocale, t, type Account, type DriverProfile, type Locale, type Strings, type TransPoClient } from '@transpo/client';
import { router } from 'expo-router';
import { deviceStore } from './session-store';
import { usePush, type PushState } from './push';
import { stopTracking } from './background-location';
import { useAccountSetup, type AccountSetup } from '@transpo/ui';

/** The driver's market, for which legal documents apply (CA-QC: Pro Taxi documents and driver contract). */
export const MARKET = process.env.EXPO_PUBLIC_MARKET || 'CA-QC';

interface Ctx {
  locale: Locale;
  setLocale: (l: Locale) => void;
  s: Strings;
  api: TransPoClient;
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
}

const DriverContext = createContext<Ctx | null>(null);

export function DriverProvider({ children }: { children: React.ReactNode }) {
  const [locale, setLocale] = useState<Locale>(deviceLocale); // the phone's language until the account has one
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
  const setup = useAccountSetup(api, account, 'driver', MARKET);

  // Push: offers and cancellations while the app is closed. Tapping one opens the home tab,
  // where the live socket shows the offer again.
  const pushState = usePush(api, t(locale), !!account, () => { try { router.navigate('/'); } catch { /* not mounted yet */ } });

  const value = useMemo<Ctx>(() => ({
    locale, setLocale, s: t(locale), api, account, setAccount, setup, driver, refresh, setDriver,
    signOut: async () => { await stopTracking(); await api.auth.signOut(); },
    pushState,
  }), [locale, api, account, setup, driver, refresh, pushState]);
  return <DriverContext.Provider value={value}>{children}</DriverContext.Provider>;
}

export function useDriver(): Ctx {
  const ctx = useContext(DriverContext);
  if (!ctx) throw new Error('useDriver outside DriverProvider');
  return ctx;
}
