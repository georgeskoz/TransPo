import { useEffect, useState } from 'react';
import { Linking, Modal, Pressable, ScrollView, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import * as Location from 'expo-location';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Banner, colors } from '@transpo/ui';
import type { LatLng } from '@transpo/geo';
import { useDriver } from './driver-context';

/** Round shield button (Home, over a trip, navigation) that opens the safety sheet. */
export function SafetyButton({ position, night, style }: { position?: LatLng; night?: boolean; style?: StyleProp<ViewStyle> }) {
  const { s } = useDriver();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Pressable onPress={() => setOpen(true)} accessibilityRole="button" accessibilityLabel={s.safety.title} hitSlop={6}
        style={[{ width: 52, height: 52, borderRadius: 26, backgroundColor: night ? colors.ink : '#fff', alignItems: 'center', justifyContent: 'center',
          shadowColor: '#000', shadowOpacity: 0.2, shadowRadius: 6, shadowOffset: { width: 0, height: 2 }, elevation: 5 }, style]}>
        <Ionicons name="shield-half" size={26} color={night ? '#60A5FA' : '#1D4ED8'} />
      </Pressable>
      <Modal visible={open} transparent animationType="slide" onRequestClose={() => setOpen(false)}>
        {open ? <SafetySheet position={position} onClose={() => setOpen(false)} /> : null}
      </Modal>
    </>
  );
}

/**
 * Safety: 911 calls straight from the first row (the phone asks to confirm), with the car's address and
 * plate to read to the operator. Recording and "follow my ride" are listed but not available yet.
 */
function SafetySheet({ position, onClose }: { position?: LatLng; onClose: () => void }) {
  const { s, api, geo, locale } = useDriver();
  const x = s.safety;
  const insets = useSafeAreaInsets();
  const [failed, setFailed] = useState(false);
  const [plate, setPlate] = useState<string>();
  /** undefined = looking, null = no position. */
  const [here, setHere] = useState<{ address?: string; at: LatLng } | null>();

  useEffect(() => {
    let gone = false;
    const locate = async () => {
      const fix = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High }).then((p) => ({ lat: p.coords.latitude, lng: p.coords.longitude })).catch(() => position);
      if (gone) return;
      if (!fix) { setHere(null); return; }
      setHere({ at: fix });
      const place = await geo.reverse(fix, { locale }).catch(() => undefined);
      if (!gone && place) setHere({ at: fix, address: place.address ?? place.label });
    };
    void locate();
    api.myVehicle().then((r) => { if (!gone) setPlate(r.vehicle?.plate); }).catch(() => undefined);
    return () => { gone = true; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <View style={{ flex: 1, justifyContent: 'flex-end' }}>
      <Pressable onPress={onClose} accessibilityLabel={s.closeLabel} accessibilityRole="button" style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, backgroundColor: 'rgba(15,23,42,0.55)' }} />
      <View style={{ backgroundColor: '#fff', borderTopLeftRadius: 24, borderTopRightRadius: 24, maxHeight: '85%', paddingBottom: insets.bottom + 12 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', padding: 16, paddingBottom: 8 }}>
          <Text style={{ flex: 1, fontSize: 24, fontWeight: '800', color: colors.ink }} accessibilityRole="header">{x.title}</Text>
          <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel={s.closeLabel} hitSlop={10}><Ionicons name="close" size={28} color={colors.ink} /></Pressable>
        </View>
        <ScrollView contentContainerStyle={{ paddingHorizontal: 16, gap: 12 }}>
          <Pressable onPress={() => { setFailed(false); Linking.openURL('tel:911').catch(() => setFailed(true)); }} accessibilityRole="button" accessibilityLabel={x.call} accessibilityHint={x.callHint}
            style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 14, backgroundColor: colors.danger, borderRadius: 16, padding: 18, opacity: pressed ? 0.85 : 1 })}>
            <Ionicons name="call" size={28} color="#fff" />
            <View style={{ flex: 1 }}>
              <Text style={{ color: '#fff', fontSize: 20, fontWeight: '800' }}>{x.call}</Text>
              <Text style={{ color: '#fff' }}>{x.callHint}</Text>
            </View>
          </Pressable>
          {failed ? <Banner tone="danger" text={x.callFailed} /> : null}
          <View style={{ backgroundColor: colors.bg, borderRadius: 16, padding: 14, gap: 4 }}>
            <Text style={{ color: colors.muted, fontWeight: '600' }}>{x.youAreHere}</Text>
            {here === undefined ? <Text style={{ color: colors.ink }}>{x.locating}</Text> : here === null ? <Text style={{ color: colors.ink }}>{x.noLocation}</Text> : (
              <>
                {here.address ? <Text style={{ fontSize: 18, fontWeight: '700', color: colors.ink }}>{here.address}</Text> : null}
                <Text style={{ color: colors.ink }}>{here.at.lat.toFixed(5)}, {here.at.lng.toFixed(5)}</Text>
              </>
            )}
            {plate ? <Text style={{ color: colors.ink }}>{x.plate} {plate}</Text> : null}
          </View>
          <Later icon="videocam-outline" title={x.record} hint={x.recordHint} soon={x.soon} />
          <Later icon="navigate-circle-outline" title={x.follow} hint={x.followHint} soon={x.soon} />
        </ScrollView>
      </View>
    </View>
  );
}

function Later({ icon, title, hint, soon }: { icon: React.ComponentProps<typeof Ionicons>['name']; title: string; hint: string; soon: string }) {
  return (
    <View accessible accessibilityRole="button" accessibilityState={{ disabled: true }} accessibilityLabel={`${title}. ${soon}`}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 10 }}>
      <Ionicons name={icon} size={28} color={colors.muted} />
      <View style={{ flex: 1 }}>
        <Text style={{ fontSize: 17, fontWeight: '700', color: colors.muted }}>{title}</Text>
        <Text style={{ color: colors.muted }}>{hint}</Text>
      </View>
      <Text style={{ fontSize: 13, fontWeight: '700', color: colors.muted, backgroundColor: colors.line, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4, overflow: 'hidden' }}>{soon}</Text>
    </View>
  );
}
