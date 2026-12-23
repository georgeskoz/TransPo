import { Share, Text, View } from 'react-native';
import { Button, colors } from '@transpo/ui';
import { useApp } from './app-context';

/**
 * What to write on the boxes: the delivery's code, and 1/3, 2/3... when there are several. The courier
 * checks it at the pickup and again before each drop-off. `other`: someone else hands the boxes over.
 */
export function BoxLabels({ code, boxes, other }: { code: string; boxes: number; other?: boolean }) {
  const { s } = useApp();
  const l = s.label;
  return (
    <View style={{ gap: 8 }}>
      <Text style={{ fontSize: 16, fontWeight: '800' }}>🏷️ {l.title}</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {Array.from({ length: boxes }, (_, i) => (
          <View key={i} style={{ borderWidth: 3, borderColor: colors.ink, borderRadius: 10, backgroundColor: '#fff', paddingHorizontal: 14, paddingVertical: 6, alignItems: 'center' }}>
            <Text selectable style={{ fontSize: 30, fontWeight: '900', letterSpacing: 4, color: colors.ink }}>{code}</Text>
            {boxes > 1 ? <Text style={{ fontSize: 16, fontWeight: '800', color: colors.ink }}>{i + 1}/{boxes}</Text> : null}
          </View>
        ))}
      </View>
      <Text style={{ color: colors.muted }}>{other ? l.howOther : l.how}{boxes > 1 ? ` ${l.numbered}` : ''}</Text>
      {other ? <Button variant="secondary" title={l.share} onPress={() => { void Share.share({ message: l.shareText(code, boxes) }).catch(() => undefined); }} /> : null}
    </View>
  );
}
