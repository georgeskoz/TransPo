import Ionicons from '@expo/vector-icons/Ionicons';
import { Tabs } from 'expo-router';
import { colors } from '@transpo/ui';
import { useDriver } from '@/src/driver-context';

type IconName = React.ComponentProps<typeof Ionicons>['name'];
const icon = (name: IconName) => ({ color, size }: { color: unknown; size: number }) => <Ionicons name={name} color={color as string} size={size} />;

export default function TabLayout() {
  const { s, driver } = useDriver();
  return (
    <Tabs screenOptions={{ tabBarActiveTintColor: colors.brand, headerTitleStyle: { fontWeight: '800' } }}>
      <Tabs.Screen name="index" options={{ title: s.homeTab, headerShown: false, tabBarIcon: icon('radio-button-on') }} />
      <Tabs.Screen name="earnings" options={{ title: s.earningsTab, tabBarIcon: icon('wallet') }} />
      {/* The meter tab is hidden entirely for drivers who can't drive taxi. */}
      <Tabs.Screen name="meter" options={{ title: s.meterTitle, tabBarIcon: icon('speedometer'), href: driver?.can_drive_taxi ? undefined : null }} />
      <Tabs.Screen name="onboarding" options={{ title: s.onboarding, tabBarIcon: icon('document-text') }} />
      <Tabs.Screen name="account" options={{ title: s.account, tabBarIcon: icon('person-circle') }} />
    </Tabs>
  );
}
