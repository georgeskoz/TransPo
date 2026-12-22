import { useState } from 'react';
import { Image, Text, View } from 'react-native';
import { colors } from './theme';

/** Someone's photo in a circle, or their initials when there is none (or it doesn't load). */
export function PersonPhoto({ uri, name, size = 72 }: { uri?: string | null; name?: string | null; size?: number }) {
  const [failed, setFailed] = useState<string>();
  const box = { width: size, height: size, borderRadius: size / 2 };
  if (uri && failed !== uri) {
    return <Image source={{ uri }} onError={() => setFailed(uri)} style={{ ...box, backgroundColor: colors.line }} accessibilityLabel={name ?? undefined} accessibilityIgnoresInvertColors />;
  }
  const initials = (name ?? '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('');
  return (
    <View style={{ ...box, backgroundColor: colors.brand, alignItems: 'center', justifyContent: 'center' }} accessibilityLabel={name ?? undefined}>
      <Text style={{ color: '#fff', fontSize: size * 0.36, fontWeight: '800' }}>{initials || '?'}</Text>
    </View>
  );
}
