import { Pressable, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Card, colors } from '@transpo/ui';
import type { ParcelSize } from '@transpo/client';
import { useApp } from './app-context';

/** What a tap on the courier home already tells us about the delivery. */
export interface CourierStart { kind: 'send' | 'receive'; size?: ParcelSize; note?: string }

type IconName = React.ComponentProps<typeof Ionicons>['name'];
type Idea = 'documents' | 'forgot' | 'gift' | 'store' | 'order' | 'supplies';

const IDEAS: { id: Idea; icon: IconName; kind: CourierStart['kind']; size: ParcelSize }[] = [
  { id: 'documents', icon: 'document-text-outline', kind: 'send', size: 'small' },
  { id: 'forgot', icon: 'key-outline', kind: 'receive', size: 'small' },
  { id: 'gift', icon: 'gift-outline', kind: 'send', size: 'small' },
  { id: 'store', icon: 'bag-handle-outline', kind: 'receive', size: 'medium' },
  { id: 'order', icon: 'storefront-outline', kind: 'send', size: 'medium' },
  { id: 'supplies', icon: 'cube-outline', kind: 'receive', size: 'medium' },
];

/** First screen of the Package tab: send or receive in one tap, or start from a common errand. */
export function CourierHome({ onStart }: { onStart: (x: CourierStart) => void }) {
  const { s } = useApp();
  const c = s.courier;
  return (
    <>
      <Pressable onPress={() => onStart({ kind: 'send' })} accessibilityRole="button"
        style={{ flexDirection: 'row', alignItems: 'center', gap: 12, height: 56, paddingHorizontal: 18, borderRadius: 28, borderWidth: 1, borderColor: colors.line, backgroundColor: '#fff' }}>
        <Ionicons name="search" size={22} color={colors.brand} />
        <Text style={{ flex: 1, fontSize: 17, color: colors.muted }}>{c.where}</Text>
      </Pressable>

      <View style={{ marginTop: 16, marginBottom: 8 }}>
        <Text accessibilityRole="header" style={{ fontSize: 20, fontWeight: '800', color: colors.ink }}>{c.title}</Text>
        <Text style={{ fontSize: 15, color: colors.muted }}>{c.sub}</Text>
      </View>
      <Card style={{ paddingVertical: 4 }}>
        <Choice icon="arrow-up" title={c.send} hint={c.sendHint} onPress={() => onStart({ kind: 'send' })} />
        <View style={{ height: 1, backgroundColor: colors.line, marginLeft: 64 }} />
        <Choice icon="arrow-down" title={c.receive} hint={c.receiveHint} onPress={() => onStart({ kind: 'receive' })} />
      </Card>

      <Text accessibilityRole="header" style={{ fontSize: 20, fontWeight: '800', color: colors.ink, marginTop: 8, marginBottom: 8 }}>{c.ideas}</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 16 }}>
        {IDEAS.map((x) => (
          <Pressable key={x.id} onPress={() => onStart({ kind: x.kind, size: x.size, note: c.notes[x.id] })} accessibilityRole="button"
            style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, paddingHorizontal: 14, borderRadius: 22, backgroundColor: colors.brandSoft }}>
            <Ionicons name={x.icon} size={18} color={colors.brand} />
            <Text style={{ fontSize: 15, fontWeight: '600', color: colors.brand }}>{c[x.id]}</Text>
          </Pressable>
        ))}
      </View>

      <Card style={{ gap: 10 }}>
        <Text style={{ fontSize: 16, fontWeight: '800', color: colors.ink }}>{c.perksTitle}</Text>
        {c.perks.map((text) => (
          <View key={text} style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <Ionicons name="checkmark-circle" size={20} color={colors.parcel} />
            <Text style={{ flex: 1, fontSize: 15, color: colors.ink }}>{text}</Text>
          </View>
        ))}
      </Card>
    </>
  );
}

function Choice({ icon, title, hint, onPress }: { icon: IconName; title: string; hint: string; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={title} accessibilityHint={hint}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 16, paddingVertical: 14 }}>
      <View style={{ width: 48, height: 48, borderRadius: 14, backgroundColor: colors.brandSoft, alignItems: 'center', justifyContent: 'center' }}>
        <Ionicons name={icon} size={24} color={colors.brand} />
      </View>
      <View style={{ flex: 1 }}>
        <Text style={{ fontSize: 17, fontWeight: '700', color: colors.ink }}>{title}</Text>
        <Text style={{ fontSize: 14, color: colors.muted }}>{hint}</Text>
      </View>
      <Ionicons name="chevron-forward" size={20} color={colors.muted} />
    </Pressable>
  );
}
