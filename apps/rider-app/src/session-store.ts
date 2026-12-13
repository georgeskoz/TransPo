import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import type { Session, SessionStore } from '@transpo/client';
import type { LocaleStore } from '@transpo/ui';

/** Keychain / Keystore on phones; localStorage on the web build. */
export function deviceStore(key: string): SessionStore {
  const web = Platform.OS === 'web';
  return {
    async load() {
      const raw = web ? globalThis.localStorage?.getItem(key) : await SecureStore.getItemAsync(key);
      try { return raw ? (JSON.parse(raw) as Session) : null; } catch { return null; }
    },
    async save(s) {
      if (web) {
        if (s) globalThis.localStorage?.setItem(key, JSON.stringify(s)); else globalThis.localStorage?.removeItem(key);
      } else if (s) {
        await SecureStore.setItemAsync(key, JSON.stringify(s));
      } else {
        await SecureStore.deleteItemAsync(key);
      }
    },
  };
}

/**
 * The language the person picked (FR / EN), kept on this device so it survives sign-in, sign-out
 * and restarts. Not secret: AsyncStorage would do, but SecureStore is already installed.
 */
export function localeStore(key: string): LocaleStore {
  const web = Platform.OS === 'web';
  return {
    async load() {
      const v = web ? globalThis.localStorage?.getItem(key) : await SecureStore.getItemAsync(key);
      return v === 'fr' || v === 'en' ? v : null;
    },
    async save(l) {
      if (web) globalThis.localStorage?.setItem(key, l); else await SecureStore.setItemAsync(key, l);
    },
  };
}
