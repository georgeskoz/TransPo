import { Pressable, Text, View } from 'react-native';
import type { Href } from 'expo-router';
import { driverNumber } from '@transpo/client';
import { PersonPhoto, Screen, colors } from '@transpo/ui';
import { useDriver } from '@/src/driver-context';
import { MenuRow, OnlineBar, type IconName } from '@/src/menu-row';

interface Item { icon: IconName; title: string; hint?: string; href: Href }

/** Menu tab: everything that isn't driving or earnings, in three groups, one tap each. */
export default function MenuScreen() {
  const { s, api, account, driver, signOut } = useDriver();
  const taxi = driver?.driver_class === 'taxi_and_delivery';
  const groups: { title: string; items: Item[] }[] = [
    { title: s.menuWork, items: [
      { icon: 'time', title: s.rides.title, hint: s.rides.menuHint, href: '/rides' as Href },
      { icon: 'options', title: s.prefsTitle, hint: [s.prefsServices, s.prefsFilters].join(' · '), href: '/preferences' },
      ...(driver?.can_drive_taxi ? [{ icon: 'clipboard' as IconName, title: s.menuInspection, href: '/inspection' as Href }] : []),
    ] },
    { title: s.menuManage, items: [
      ...(taxi ? [{ icon: 'car' as IconName, title: s.menuVehicle, href: '/vehicle' as Href }] : []),
      { icon: 'document-text', title: s.menuDocuments, hint: s.menuDocumentsHint, href: '/documents' },
    ] },
    { title: s.menuMoney, items: [
      { icon: 'card', title: s.menuPayouts, hint: s.menuPayoutsHint, href: '/payouts' },
      { icon: 'calculator', title: s.menuTaxInfo, href: '/tax-info' },
    ] },
    { title: s.menuAccount, items: [
      { icon: 'settings', title: s.settings.title, hint: s.settings.hint, href: '/settings' as Href },
      { icon: 'person-circle', title: s.menuProfile, href: '/profile' },
    ] },
  ];
  return (
    <View style={{ flex: 1 }}>
    <OnlineBar />
    <Screen>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
        <PersonPhoto uri={api.mediaUrl(driver?.photo_url)} name={account?.full_name} size={64} />
        <View style={{ gap: 2, flex: 1 }}>
          <Text style={{ fontSize: 26, fontWeight: '800', color: colors.ink }}>{account?.full_name ?? s.menuTab}</Text>
          {driver?.fleet_number != null ? <Text style={{ color: colors.muted }}>{s.driverId} #{driverNumber(driver.fleet_number)}</Text> : null}
        </View>
      </View>
      {groups.map((g) => (
        <View key={g.title} style={{ gap: 4 }}>
          <Text style={{ fontSize: 20, fontWeight: '800', color: colors.ink, marginTop: 8 }} accessibilityRole="header">{g.title}</Text>
          {g.items.map((it) => <MenuRow key={it.title} {...it} />)}
        </View>
      ))}
      <Pressable onPress={() => { void signOut(); }} accessibilityRole="button" style={{ paddingVertical: 16 }}>
        <Text style={{ fontSize: 17, fontWeight: '700', color: colors.danger }}>{s.signOut}</Text>
      </Pressable>
    </Screen>
    </View>
  );
}
