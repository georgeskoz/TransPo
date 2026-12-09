import { router } from 'expo-router';
import { CompleteAccount, Segmented } from '@transpo/ui';
import { useDriver } from '@/src/driver-context';

/** New driver (legal name, confirmed email, terms and driver contract), or new versions to accept. */
export default function SignUp() {
  const { api, s, locale, setLocale, account, setAccount, setup, signOut } = useDriver();
  if (!account) return null;
  return (
    <CompleteAccount
      api={api} s={s} locale={locale === 'en' ? 'en-CA' : 'fr-CA'} role="driver" account={account} setup={setup}
      onOpenDoc={(id) => router.push(`/legal/${id}`)} onSignOut={() => { signOut().catch(() => undefined); }}
      onDone={(u) => { setAccount(u); setup.reload(); }}
      header={<Segmented value={locale} onChange={setLocale} options={[{ value: 'fr', label: 'Français' }, { value: 'en', label: 'English' }]} />}
    />
  );
}
