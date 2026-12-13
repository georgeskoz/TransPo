import { useCallback, useMemo, useRef, useState } from 'react';
import { deviceLocale, type Account, type Locale, type TransPoClient } from '@transpo/client';

/** Where an app keeps the language the person picked (device storage). */
export interface LocaleStore {
  load(): Promise<Locale | null>;
  save(l: Locale): Promise<void>;
}

const tagOf = (l: Locale) => (l === 'en' ? 'en-CA' : 'fr-CA');

/**
 * The app's language. One rule: the last FR / EN the person tapped wins, wherever they tapped it
 * (sign-in screen, Account, a legal page), and it is remembered on the phone.
 *
 * Before this, a tap only changed the screen until the next account reload: signing in, or
 * reopening the app, put back the account's saved language (French by default), so "English"
 * seemed to switch back to French on its own.
 *
 * - Nothing picked yet: the account's language once signed in, else the phone's language.
 * - Picked: kept on the phone and copied to the account (texts, emails and receipts follow it).
 */
export function useLocaleChoice(api: TransPoClient, store: LocaleStore, onAccount?: (a: Account) => void) {
  const [locale, setLocale] = useState<Locale>(deviceLocale);
  const chosen = useRef<Locale | null>(null);
  const loaded = useMemo(
    () => store.load().then((l) => { if (l && !chosen.current) { chosen.current = l; setLocale(l); } }).catch(() => undefined),
    [store],
  );

  /** Copies the picked language to the signed-in account (no-op when signed out or already equal). */
  const push = useCallback(async (user?: Account | null): Promise<Account | null | undefined> => {
    const want = chosen.current;
    if (!want) return user;
    const current = user ?? (await api.auth.restore().catch(() => null))?.user;
    if (!current || current.locale === tagOf(want)) return user;
    try {
      const r = await api.auth.updateProfile({ locale: tagOf(want) });
      onAccount?.(r.user);
      return r.user;
    } catch { return user; } // offline: tried again at the next account load
  }, [api, onAccount]);

  /** Call with the account each time it is (re)loaded. Returns the account to keep. */
  const syncAccount = useCallback(async (user: Account | null | undefined): Promise<Account | null | undefined> => {
    await loaded;
    if (!user) return user;
    if (!chosen.current) {
      if (user.locale) setLocale(user.locale === 'en-CA' ? 'en' : 'fr');
      return user;
    }
    return push(user);
  }, [loaded, push]);

  /** The FR / EN buttons. */
  const choose = useCallback((l: Locale) => {
    chosen.current = l;
    setLocale(l);
    store.save(l).catch(() => undefined);
    push().catch(() => undefined);
  }, [store, push]);

  return { locale, choose, syncAccount };
}
