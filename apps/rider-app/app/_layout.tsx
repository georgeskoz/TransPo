import { Stack, useSegments } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { ActivityIndicator, View } from 'react-native';
import { Segmented, SignInScreen, colors } from '@transpo/ui';
import { AppProvider, useApp } from '@/src/app-context';
import { BrandHeader } from '@/src/brand';

export { ErrorBoundary } from 'expo-router';

/** Shows sign-in until there is a session, then the tabs. */
function Gate() {
  const { account, api, s, locale, setLocale, reloadAccount, brand } = useApp();
  const segments = useSegments();
  // The parcel tracking page is public: recipients open it without an account.
  if (segments[0] === 'track') return <Stack screenOptions={{ headerShown: false }}><Stack.Screen name="track/[token]" /></Stack>;
  if (account === undefined) {
    return <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg }}><ActivityIndicator color={colors.brand} /></View>;
  }
  if (!account) {
    return (
      <SignInScreen
        api={api} s={s} subtitle={s.riderSignInSub} locale={locale === 'en' ? 'en-CA' : 'fr-CA'} onSignedIn={reloadAccount}
        header={<>
          <BrandHeader brand={brand} locale={locale} large />
          <Segmented value={locale} onChange={setLocale} options={[{ value: 'fr', label: 'Français' }, { value: 'en', label: 'English' }]} />
        </>}
      />
    );
  }
  return (
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Screen name="(tabs)" />
      <Stack.Screen name="track/[token]" />
    </Stack>
  );
}

export default function RootLayout() {
  return (
    <AppProvider>
      <StatusBar style="dark" />
      <Gate />
    </AppProvider>
  );
}
