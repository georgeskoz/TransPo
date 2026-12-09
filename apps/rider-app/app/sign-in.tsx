import { Segmented, SignInScreen } from '@transpo/ui';
import { useApp } from '@/src/app-context';
import { BrandHeader } from '@/src/brand';

const SUPPORT_EMAIL = process.env.EXPO_PUBLIC_SUPPORT_EMAIL;

/** Sign-in and sign-up by phone, with recovery by email for a lost number. Shown while signed out. */
export default function SignIn() {
  const { api, s, locale, setLocale, reloadAccount, brand } = useApp();
  return (
    <SignInScreen
      api={api} s={s} subtitle={s.auth.phoneSubRider} locale={locale === 'en' ? 'en-CA' : 'fr-CA'} onSignedIn={reloadAccount} supportEmail={SUPPORT_EMAIL}
      header={<>
        <BrandHeader brand={brand} locale={locale} large />
        <Segmented value={locale} onChange={setLocale} options={[{ value: 'fr', label: 'Français' }, { value: 'en', label: 'English' }]} />
      </>}
    />
  );
}
