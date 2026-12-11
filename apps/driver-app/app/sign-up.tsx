import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CompleteAccount } from '@transpo/ui';
import { useDriver } from '@/src/driver-context';
import { DriverAuthHero } from '@/src/auth-hero';

/** New driver (legal name, confirmed email, terms and driver contract), or new versions to accept. */
export default function SignUp() {
  const { api, s, locale, setLocale, account, setAccount, setup, signOut } = useDriver();
  const insets = useSafeAreaInsets();
  if (!account) return null;
  return (
    <CompleteAccount
      api={api} s={s} locale={locale === 'en' ? 'en-CA' : 'fr-CA'} role="driver" account={account} setup={setup}
      onOpenDoc={(id) => router.push(`/legal/${id}`)} onSignOut={() => { signOut().catch(() => undefined); }}
      onDone={(u) => { setAccount(u); setup.reload(); }}
      hero={<DriverAuthHero s={s} />} insetTop={insets.top} language={{ value: locale, onChange: setLocale }}
    />
  );
}
