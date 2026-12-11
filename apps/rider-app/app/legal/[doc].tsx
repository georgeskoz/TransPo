import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LegalScreen } from '@transpo/ui/src/legal';
import { useApp } from '@/src/app-context';

/** Terms of use and privacy policy, readable before sign-in (linked from sign-up) and from the Account tab. */
export default function LegalDocumentScreen() {
  const { doc } = useLocalSearchParams<{ doc: string }>();
  const { locale, setLocale } = useApp();
  const insets = useSafeAreaInsets();
  return <LegalScreen id={doc} locale={locale} setLocale={setLocale} insetTop={insets.top} onBack={() => (router.canGoBack() ? router.back() : router.replace('/'))} />;
}
