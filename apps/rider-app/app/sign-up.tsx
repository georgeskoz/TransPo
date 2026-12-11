import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CompleteAccount } from '@transpo/ui';
import { useApp } from '@/src/app-context';
import { AuthHero } from '@/src/brand';

/** New account (name, confirmed email, terms), or new versions of the terms to accept. */
export default function SignUp() {
  const { api, s, locale, setLocale, account, setAccount, setup, brand, signOut } = useApp();
  const insets = useSafeAreaInsets();
  if (!account) return null;
  return (
    <CompleteAccount
      api={api} s={s} locale={locale === 'en' ? 'en-CA' : 'fr-CA'} role="rider" account={account} setup={setup}
      onOpenDoc={(id) => router.push(`/legal/${id}`)} onSignOut={() => { signOut().catch(() => undefined); }}
      onDone={(u) => { setAccount(u); setup.reload(); }}
      hero={<AuthHero brand={brand} locale={locale} compact />} insetTop={insets.top} language={{ value: locale, onChange: setLocale }}
    />
  );
}
