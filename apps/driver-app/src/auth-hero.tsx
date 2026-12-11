import { Image, Text, View } from 'react-native';
import type { Strings } from '@transpo/client';

const MARK = require('../assets/images/transpo-mark.png');

/** TransPo mark and name for the dark band of the driver sign-in and sign-up screens. */
export function DriverAuthHero({ s }: { s: Strings }) {
  return (
    <View style={{ alignItems: 'center', gap: 8 }}>
      <Image source={MARK} style={{ width: 96, height: 96 }} accessibilityLabel="TransPo" />
      <Text style={{ color: '#fff', fontSize: 32, fontWeight: '900', letterSpacing: -0.5 }}>TransPo</Text>
      <View style={{ backgroundColor: '#F59E0B', borderRadius: 999, paddingVertical: 4, paddingHorizontal: 12 }}>
        <Text style={{ color: '#0C162F', fontSize: 13, fontWeight: '800', letterSpacing: 0.5 }}>{s.auth.driverAppTag.toUpperCase()}</Text>
      </View>
    </View>
  );
}
