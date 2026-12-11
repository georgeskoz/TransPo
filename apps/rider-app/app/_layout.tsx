import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { ActivityIndicator, View } from 'react-native';
import { colors } from '@transpo/ui';
import { AppProvider, useApp } from '@/src/app-context';

export { ErrorBoundary } from 'expo-router';

/**
 * Signed out: sign-in. Signed in with sign-up left to do (new account, or new terms): sign-up. Then the
 * tabs. Parcel tracking (/track, for recipients) and the legal documents (/legal, linked from sign-up)
 * open without an account; a legal document opens over sign-up, which keeps what was typed.
 */
function Gate() {
  const { account, setup } = useApp();
  if (account === undefined || setup.loading) {
    return <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg }}><ActivityIndicator color={colors.brand} /></View>;
  }
  return (
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Protected guard={!account}>
        <Stack.Screen name="sign-in" />
      </Stack.Protected>
      <Stack.Protected guard={!!account && setup.needed}>
        <Stack.Screen name="sign-up" />
      </Stack.Protected>
      <Stack.Protected guard={!!account && !setup.needed}>
        <Stack.Screen name="(tabs)" />
      </Stack.Protected>
      <Stack.Screen name="track/[token]" />
      {/* Over sign-up or the Account tab; swipe right or "Back" returns with what was typed. */}
      <Stack.Screen name="legal/[doc]" options={{ gestureEnabled: true, fullScreenGestureEnabled: true }} />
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
