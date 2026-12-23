import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { ActivityIndicator, View } from 'react-native';
import { colors } from '@transpo/ui';
import { DriverProvider, useDriver } from '@/src/driver-context';
// Registers the background location task at startup (the OS may launch the app just for it).
import '@/src/background-location';

export { ErrorBoundary } from 'expo-router';

const Loading = () => (
  <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg }}><ActivityIndicator color={colors.brand} /></View>
);

/**
 * Signed out: sign-in. Then sign-up (legal name, confirmed email, terms and driver contract) for new
 * accounts or new versions, then driver profile setup for new drivers, then the tabs. The legal
 * documents (/legal) open without an account, over sign-up, which keeps what was typed.
 */
function Gate() {
  const { account, driver, setup, s } = useDriver();
  // Solid header: with iOS 26's default see-through one, the page starts under it and its top is hidden.
  const page = (title: string) => ({ headerShown: true, headerTransparent: false, headerStyle: { backgroundColor: '#fff' }, title, headerBackTitle: s.insp.back, headerTitleStyle: { fontWeight: '800' as const } });
  if (account === undefined || setup.loading) return <Loading />;
  const ready = !!account && !setup.needed;
  if (ready && driver === undefined) return <Loading />;
  return (
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Protected guard={!account}>
        <Stack.Screen name="sign-in" />
      </Stack.Protected>
      <Stack.Protected guard={!!account && setup.needed}>
        <Stack.Screen name="sign-up" />
      </Stack.Protected>
      <Stack.Protected guard={ready && driver === null}>
        <Stack.Screen name="driver-setup" />
      </Stack.Protected>
      <Stack.Protected guard={ready && !!driver}>
        <Stack.Screen name="(tabs)" />
        {/* Pro Taxi daily vehicle inspection, opened from the home tab. */}
        <Stack.Screen name="inspection" options={{ gestureEnabled: true }} />
        {/* Pages opened from the Menu tab (Preferences also from Home), with a header and back button. */}
        <Stack.Screen name="preferences" options={page(s.prefsTitle)} />
        <Stack.Screen name="rides" options={page(s.rides.title)} />
        <Stack.Screen name="vehicle" options={page(s.menuVehicle)} />
        <Stack.Screen name="documents" options={page(s.menuDocuments)} />
        <Stack.Screen name="payouts" options={page(s.menuPayouts)} />
        <Stack.Screen name="tax-info" options={page(s.menuTaxInfo)} />
        <Stack.Screen name="settings/index" options={page(s.settings.title)} />
        <Stack.Screen name="settings/[page]" options={page(s.settings.title)} />
        <Stack.Screen name="trip/[id]" options={page(s.trip.title)} />
        <Stack.Screen name="profile" options={page(s.menuProfile)} />
      </Stack.Protected>
      {/* Over sign-up or the Account tab; swipe right or "Back" returns with what was typed. */}
      <Stack.Screen name="legal/[doc]" options={{ gestureEnabled: true, fullScreenGestureEnabled: true }} />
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
