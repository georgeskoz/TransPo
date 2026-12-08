import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { DriverProvider } from '@/src/driver-context';

export { ErrorBoundary } from 'expo-router';

export default function RootLayout() {
  return (
    <DriverProvider>
      <StatusBar style="dark" />
      <Stack screenOptions={{ headerShown: false }}>
        <Stack.Screen name="(tabs)" />
      </Stack>
    </DriverProvider>
  );
}
