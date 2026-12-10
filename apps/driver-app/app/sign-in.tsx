import { Segmented, SignInScreen } from '@transpo/ui';
import { useDriver } from '@/src/driver-context';

const SUPPORT_EMAIL = process.env.EXPO_PUBLIC_SUPPORT_EMAIL;

/** Sign-in and sign-up by phone, with recovery by email for a lost number. Shown while signed out. */
export default function SignIn() {
  const { api, s, locale, setLocale, refresh } = useDriver();
  return (
    <SignInScreen
      api={api} s={s} subtitle={s.auth.phoneSubDriver} locale={locale === 'en' ? 'en-CA' : 'fr-CA'} supportEmail={SUPPORT_EMAIL}
      onSignedIn={() => { refresh().catch(() => undefined); }}
      header={<Segmented value={locale} onChange={setLocale} options={[{ value: 'fr', label: 'Français' }, { value: 'en', label: 'English' }]} />}
    />
  );
}
