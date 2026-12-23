import { Pressable, Switch, Text, View } from 'react-native';
import { router, type Href } from 'expo-router';
import Ionicons from '@expo/vector-icons/Ionicons';
import { colors } from '@transpo/ui';
import { useDriver } from './driver-context';

export type IconName = React.ComponentProps<typeof Ionicons>['name'];

/** One line of the Menu and Settings lists: icon, title, optional hint, arrow. */
export function MenuRow({ icon, title, hint, href }: { icon: IconName; title: string; hint?: string; href: Href }) {
  return (
    <Pressable onPress={() => router.push(href)} accessibilityRole="button" accessibilityLabel={title}
      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 14, borderBottomWidth: 1,
        borderBottomColor: colors.line, opacity: pressed ? 0.6 : 1 })}>
      <Ionicons name={icon} size={24} color={colors.ink} />
      <View style={{ flex: 1 }}>
        <Text style={{ fontSize: 17, fontWeight: '600', color: colors.ink }}>{title}</Text>
        {hint ? <Text style={{ color: colors.muted }}>{hint}</Text> : null}
      </View>
      <Ionicons name="chevron-forward" size={20} color={colors.muted} />
    </Pressable>
  );
}

export function PrefSwitch({ title, hint, value, onChange, disabled }: { title: string; hint: string; value: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 6 }}>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ fontSize: 16, fontWeight: '700', color: colors.ink }}>{title}</Text>
        <Text style={{ color: colors.muted }}>{hint}</Text>
      </View>
      <Switch value={value} onValueChange={onChange} disabled={disabled} accessibilityLabel={title} trackColor={{ true: colors.parcel, false: colors.line }} />
    </View>
  );
}

/** "You're online" bar on the tabs away from the map: one tap back to it. */
export function OnlineBar() {
  const { s, driver } = useDriver();
  if (!driver || driver.active_mode === 'offline') return null;
  return (
    <Pressable onPress={() => router.navigate('/')} accessibilityRole="button"
      style={{ flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: '#1D4ED8', paddingHorizontal: 16, paddingVertical: 12 }}>
      <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: '#86EFAC' }} />
      <Text style={{ flex: 1, color: '#fff', fontWeight: '700', fontSize: 15 }}>{s.openMap}</Text>
      <Ionicons name="chevron-forward" size={18} color="#fff" />
    </Pressable>
  );
}
