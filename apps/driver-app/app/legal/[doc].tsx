import { router, useLocalSearchParams } from 'expo-router';
import { LegalScreen } from '@transpo/ui/src/legal';
import { useDriver } from '@/src/driver-context';

/** Driver terms, the TransPo / Pro Taxi / driver contract and the privacy policy, before sign-in and from the Account tab. */
export default function LegalDocumentScreen() {
  const { doc } = useLocalSearchParams<{ doc: string }>();
  const { locale, setLocale } = useDriver();
  return <LegalScreen id={doc} locale={locale} setLocale={setLocale} onBack={() => (router.canGoBack() ? router.back() : router.replace('/'))} />;
}
