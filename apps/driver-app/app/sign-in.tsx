import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { SignInScreen } from '@transpo/ui';
import { useDriver } from '@/src/driver-context';
import { DriverAuthHero } from '@/src/auth-hero';

const SUPPORT_EMAIL = process.env.EXPO_PUBLIC_SUPPORT_EMAIL || 'transpoeze@gmail.com';

/** Sign-in and sign-up by phone, with recovery by email for a lost number. Shown while signed out. */
export default function SignIn() {
  const { api, s, locale, setLocale, refresh } = useDriver();
  const insets = useSafeAreaInsets();
  return (
    <SignInScreen
      api={api} s={s} subtitles={{ sign_in: s.auth.signInSubDriver, sign_up: s.auth.signUpSubDriver }} locale={locale === 'en' ? 'en-CA' : 'fr-CA'} supportEmail={SUPPORT_EMAIL}
      onSignedIn={() => { refresh().catch(() => undefined); }}
      hero={<DriverAuthHero s={s} />} insetTop={insets.top} language={{ value: locale, onChange: setLocale }}
    />
  );
}
