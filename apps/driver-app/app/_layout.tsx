import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { ActivityIndicator, View } from 'react-native';
import { Segmented, SignInScreen, colors } from '@transpo/ui';
import { DriverProvider, useDriver } from '@/src/driver-context';
import { DriverSetup } from '@/src/driver-setup';
// Registers the background location task at startup (the OS may launch the app just for it).
import '@/src/background-location';

export { ErrorBoundary } from 'expo-router';

const Loading = () => (
  <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg }}><ActivityIndicator color={colors.brand} /></View>
);

/** Sign-in first, then driver profile setup for new drivers, then the tabs. */
function Gate() {
  const { account, driver, api, s, locale, setLocale, refresh } = useDriver();
  if (account === undefined) return <Loading />;
  if (!account) {
    return (
      <SignInScreen
        api={api} s={s} subtitle={s.driverSignInSub} locale={locale === 'en' ? 'en-CA' : 'fr-CA'} onSignedIn={() => { refresh().catch(() => undefined); }}
        header={<Segmented value={locale} onChange={setLocale} options={[{ value: 'fr', label: 'Français' }, { value: 'en', label: 'English' }]} />}
      />
    );
  }
  if (driver === undefined) return <Loading />;
  if (driver === null) return <DriverSetup />;
  return (
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Screen name="(tabs)" />
    </Stack>
  );
}

export default function RootLayout() {
  return (
    <DriverProvider>
      <StatusBar style="dark" />
      <Gate />
    </DriverProvider>
  );
}
