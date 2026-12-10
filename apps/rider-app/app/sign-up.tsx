import { router } from 'expo-router';
import { CompleteAccount, Segmented } from '@transpo/ui';
import { useApp } from '@/src/app-context';
import { BrandHeader } from '@/src/brand';

/** New account (name, email, terms), or new versions of the terms to accept. */
export default function SignUp() {
  const { api, s, locale, setLocale, account, setAccount, setup, brand, signOut } = useApp();
  if (!account) return null;
  return (
    <CompleteAccount
      api={api} s={s} locale={locale === 'en' ? 'en-CA' : 'fr-CA'} role="rider" account={account} setup={setup}
      onOpenDoc={(id) => router.push(`/legal/${id}`)} onSignOut={() => { signOut().catch(() => undefined); }}
      onDone={(u) => { setAccount(u); setup.reload(); }}
      header={<>
        <BrandHeader brand={brand} locale={locale} />
        <Segmented value={locale} onChange={setLocale} options={[{ value: 'fr', label: 'Français' }, { value: 'en', label: 'English' }]} />
      </>}
    />
  );
}
