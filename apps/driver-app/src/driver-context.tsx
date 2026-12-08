import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { createClient, t, type DriverProfile, type Locale, type Strings, type TransPoClient } from '@transpo/client';

interface Ctx {
  locale: Locale;
  setLocale: (l: Locale) => void;
  s: Strings;
  api: TransPoClient;
  driver?: DriverProfile;
  refresh: () => Promise<void>;
  setDriver: (d: DriverProfile) => void;
}

const DriverContext = createContext<Ctx | null>(null);

export function DriverProvider({ children }: { children: React.ReactNode }) {
  const [locale, setLocale] = useState<Locale>('fr');
  const [driver, setDriver] = useState<DriverProfile>();
  // TODO(auth): replace EXPO_PUBLIC_DRIVER_ID with the signed-in session.
  const api = useMemo(() => createClient({ baseUrl: process.env.EXPO_PUBLIC_API_URL, getAuth: () => process.env.EXPO_PUBLIC_DRIVER_ID }), []);
  const refresh = useCallback(async () => setDriver(await api.getDriver()), [api]);
  useEffect(() => { refresh().catch(() => undefined); }, [refresh]);
  const value = useMemo<Ctx>(() => ({ locale, setLocale, s: t(locale), api, driver, refresh, setDriver }), [locale, api, driver, refresh]);
  return <DriverContext.Provider value={value}>{children}</DriverContext.Provider>;
}

export function useDriver(): Ctx {
  const ctx = useContext(DriverContext);
  if (!ctx) throw new Error('useDriver outside DriverProvider');
  return ctx;
}
