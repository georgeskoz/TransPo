import Ionicons from '@expo/vector-icons/Ionicons';
import { Tabs } from 'expo-router';
import { colors } from '@transpo/ui';
import { useApp } from '@/src/app-context';
import { BrandHeader } from '@/src/brand';

type IconName = React.ComponentProps<typeof Ionicons>['name'];
const icon = (name: IconName) => ({ color, size }: { color: unknown; size: number }) => <Ionicons name={name} color={color as string} size={size} />;

export default function TabLayout() {
  const { s, brand, locale } = useApp();
  // The market's brand (Pro Taxi, powered by TransPo, in Quebec) heads the booking screens.
  const branded = () => <BrandHeader brand={brand} locale={locale} />;
  return (
    <Tabs screenOptions={{ tabBarActiveTintColor: colors.brand, headerTitleStyle: { fontWeight: '800' } }}>
      <Tabs.Screen name="index" options={{ title: s.ride, headerTitle: branded, tabBarIcon: icon('car') }} />
      <Tabs.Screen name="package" options={{ title: s.package, headerTitle: branded, tabBarIcon: icon('cube') }} />
      <Tabs.Screen name="trips" options={{ title: s.trips, tabBarIcon: icon('time') }} />
      <Tabs.Screen name="account" options={{ title: s.account, tabBarIcon: icon('person-circle') }} />
    </Tabs>
  );
}
