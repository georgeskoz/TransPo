import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { SignInScreen } from '@transpo/ui';
import { useApp } from '@/src/app-context';
import { AuthHero } from '@/src/brand';

const SUPPORT_EMAIL = process.env.EXPO_PUBLIC_SUPPORT_EMAIL || 'transpoeze@gmail.com';

/** Sign-in and sign-up by phone, with recovery by email for a lost number. Shown while signed out. */
export default function SignIn() {
  const { api, s, locale, setLocale, reloadAccount, brand } = useApp();
  const insets = useSafeAreaInsets();
  return (
    <SignInScreen
      api={api} s={s} subtitles={{ sign_in: s.auth.signInSubRider, sign_up: s.auth.signUpSubRider }} locale={locale === 'en' ? 'en-CA' : 'fr-CA'} onSignedIn={reloadAccount} supportEmail={SUPPORT_EMAIL}
      hero={<AuthHero brand={brand} locale={locale} />} insetTop={insets.top} language={{ value: locale, onChange: setLocale }}
    />
  );
}
