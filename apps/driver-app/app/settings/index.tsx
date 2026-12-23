import { Text } from 'react-native';
import { Screen, colors } from '@transpo/ui';
import { useDriver } from '@/src/driver-context';
import { MenuRow } from '@/src/menu-row';

/** Menu > Settings. Each line opens its own page (settings/[page].tsx). */
export default function SettingsScreen() {
  const { s } = useDriver();
  const x = s.settings;
  const head = (t: string) => <Text style={{ fontSize: 20, fontWeight: '800', color: colors.ink, marginTop: 8 }} accessibilityRole="header">{t}</Text>;
  return (
    <Screen>
      {head(x.account)}
      <MenuRow icon="person-circle-outline" title={s.menuProfile} href="/profile" />
      <MenuRow icon="create-outline" title={x.address} href="/settings/address" />
      {head(x.general)}
      <MenuRow icon="volume-high-outline" title={x.sounds} hint={x.soundsHint} href="/settings/sounds" />
      <MenuRow icon="mic-outline" title={x.voice} hint={x.voiceHint} href="/settings/voice" />
      <MenuRow icon="navigate-outline" title={x.navigation} hint={x.navigationHint} href="/settings/navigation" />
      <MenuRow icon="sunny-outline" title={x.display} hint={x.displayHint} href="/settings/display" />
    </Screen>
  );
}
