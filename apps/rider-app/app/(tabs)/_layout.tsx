import Ionicons from '@expo/vector-icons/Ionicons';
import { Tabs } from 'expo-router';
import { colors } from '@transpo/ui';
import { useApp } from '@/src/app-context';

type IconName = React.ComponentProps<typeof Ionicons>['name'];
const icon = (name: IconName) => ({ color, size }: { color: unknown; size: number }) => <Ionicons name={name} color={color as string} size={size} />;

export default function TabLayout() {
  const { s } = useApp();
  return (
    <Tabs screenOptions={{ tabBarActiveTintColor: colors.brand, headerTitleStyle: { fontWeight: '800' } }}>
      <Tabs.Screen name="index" options={{ title: s.ride, headerTitle: s.bookRide, tabBarIcon: icon('car') }} />
      <Tabs.Screen name="package" options={{ title: s.package, headerTitle: s.sendPackage, tabBarIcon: icon('cube') }} />
      <Tabs.Screen name="trips" options={{ title: s.trips, tabBarIcon: icon('time') }} />
      <Tabs.Screen name="account" options={{ title: s.account, tabBarIcon: icon('person-circle') }} />
    </Tabs>
  );
}
