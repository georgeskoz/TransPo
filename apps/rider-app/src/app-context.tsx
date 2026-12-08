import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { createClient, t, type Account, type Locale, type Strings, type Trip, type TransPoClient } from '@transpo/client';
import { deviceStore } from './session-store';

interface Ctx {
  locale: Locale;
  setLocale: (l: Locale) => void;
  s: Strings;
  api: TransPoClient;
  /** undefined while the stored session is loading, null when signed out. */
  account: Account | null | undefined;
  setAccount: (a: Account | null) => void;
  reloadAccount: () => Promise<void>;
  signOut: () => Promise<void>;

  addTrip: (t: Trip & { summary: string }) => void;
  trips: (Trip & { summary: string })[];
}

const AppContext = createContext<Ctx | null>(null);

/** EXPO_PUBLIC_API_URL points at the TransPo API; leave it unset for demo mode. */
export function AppProvider({ children }: { children: React.ReactNode }) {
  const [locale, setLocale] = useState<Locale>('fr');
  const [trips, setTrips] = useState<(Trip & { summary: string })[]>([]);
  const [account, setAccount] = useState<Account | null>();
  const api = useMemo(() => createClient({
    baseUrl: process.env.EXPO_PUBLIC_API_URL,
    role: 'rider',
    store: deviceStore('transpo.rider.session'),
    onSignedOut: () => { setAccount(null); setTrips([]); },
  }), []);

  const reloadAccount = useCallback(async () => {
    const session = await api.auth.restore();
    setAccount(session?.user ?? null);
    if (session?.user.locale) setLocale(session.user.locale === 'en-CA' ? 'en' : 'fr');
  }, [api]);
  useEffect(() => { reloadAccount().catch(() => setAccount(null)); }, [reloadAccount]);

  const value = useMemo<Ctx>(
    () => ({
      locale, setLocale, s: t(locale), api, account, setAccount, reloadAccount,
      signOut: () => api.auth.signOut(),
      trips, addTrip: (x) => setTrips((prev) => [x, ...prev]),
    }),
    [locale, api, account, reloadAccount, trips],
  );
  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): Ctx {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp outside AppProvider');
  return ctx;
}
