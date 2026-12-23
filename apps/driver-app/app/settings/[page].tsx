import { useEffect, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, Text, View } from 'react-native';
import * as Speech from 'expo-speech';
import { Stack, useLocalSearchParams } from 'expo-router';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Banner, Button, Card, Chip, Field, FieldLabel, Label, Screen, Segmented, colors } from '@transpo/ui';
import { PROVINCES, errorText, type HomeAddress } from '@transpo/client';
import { useDriver } from '@/src/driver-context';
import { RING_TONES, saveSettings, useDeviceSettings, type DeviceSettings } from '@/src/device-settings';
import { PrefSwitch } from '@/src/menu-row';
import { previewOfferRing, stopPreview } from '@/src/offer-ring';

const PAGES = { address: Address, sounds: Sounds, voice: Voice, navigation: Navigation, display: Display };

export default function SettingsPage() {
  const { s } = useDriver();
  const { page } = useLocalSearchParams<{ page: string }>();
  const key = (page in PAGES ? page : 'sounds') as keyof typeof PAGES;
  const Page = PAGES[key];
  return (
    <Screen>
      <Stack.Screen options={{ title: s.settings[key] }} />
      <Page />
    </Screen>
  );
}

function Radio({ label, selected, onPress }: { label: string; selected: boolean; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="radio" accessibilityState={{ selected }} accessibilityLabel={label}
      style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48 }}>
      <Ionicons name={selected ? 'radio-button-on' : 'radio-button-off'} size={24} color={selected ? colors.brand : colors.muted} />
      <Text style={{ fontSize: 17, fontWeight: '600', color: colors.ink }}>{label}</Text>
    </Pressable>
  );
}

function Sounds() {
  const { s } = useDriver();
  const x = s.settings;
  const d = useDeviceSettings();
  useEffect(() => stopPreview, []);
  return (
    <>
    <Card>
      <Label>{x.tone}</Label>
      {RING_TONES.map((tone) => (
        <View key={tone} style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <Radio label={x.tones[tone]} selected={d.ringTone === tone} onPress={() => saveSettings({ ringTone: tone })} />
          <Pressable onPress={() => previewOfferRing(tone)} accessibilityRole="button" accessibilityLabel={`${x.test}: ${x.tones[tone]}`} hitSlop={6}
            style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1, borderColor: colors.brand, borderRadius: 999, paddingHorizontal: 14, paddingVertical: 8, opacity: pressed ? 0.6 : 1 })}>
            <Ionicons name="play" size={14} color={colors.brand} />
            <Text style={{ color: colors.brand, fontWeight: '700' }}>{x.listen}</Text>
          </Pressable>
        </View>
      ))}
    </Card>
    <Card>
      <Label>{x.volume}</Label>
      <Segmented<DeviceSettings['ringVolume']> value={d.ringVolume} onChange={(ringVolume) => saveSettings({ ringVolume })}
        options={[{ value: 'low', label: x.low }, { value: 'medium', label: x.medium }, { value: 'high', label: x.high }]} />
      <Text style={{ color: colors.muted }}>{x.volumeHint}</Text>
      <PrefSwitch title={x.vibrate} hint={x.vibrateHint} value={d.vibrate} onChange={(vibrate) => saveSettings({ vibrate })} />
    </Card>
    </>
  );
}

function Voice() {
  const { s, locale } = useDriver();
  const x = s.settings;
  const d = useDeviceSettings();
  return (
    <Card>
      <PrefSwitch title={x.directions} hint={x.directionsHint} value={d.voice} onChange={(voice) => saveSettings({ voice })} />
      <Button variant="secondary" title={x.testVoice} onPress={() => { void Speech.stop(); Speech.speak(x.voiceSample, { language: locale === 'fr' ? 'fr-CA' : 'en-CA' }); }} />
    </Card>
  );
}

function Navigation() {
  const { s } = useDriver();
  const x = s.settings;
  const d = useDeviceSettings();
  const apps: { value: DeviceSettings['navApp']; label: string }[] = [
    { value: 'transpo', label: x.inApp }, { value: 'google', label: 'Google Maps' }, { value: 'waze', label: 'Waze' },
    ...(Platform.OS === 'ios' || d.navApp === 'apple' ? [{ value: 'apple' as const, label: 'Apple Maps' }] : []),
  ];
  return (
    <Card>
      <Label>{x.navApp}</Label>
      {apps.map((a) => (
        <Radio key={a.value} label={a.label} selected={d.navApp === a.value} onPress={() => saveSettings({ navApp: a.value })} />
      ))}
      {d.navApp === 'transpo'
        ? <PrefSwitch title={x.auto} hint={x.autoHint} value={d.autoNav} onChange={(autoNav) => saveSettings({ autoNav })} />
        : <Banner text={x.externalHint} />}
    </Card>
  );
}

function Display() {
  const { s, keepAwake, setKeepAwake } = useDriver();
  const x = s.settings;
  const d = useDeviceSettings();
  return (
    <Card>
      <Label>{x.map}</Label>
      <Segmented<DeviceSettings['map']> value={d.map} onChange={(map) => saveSettings({ map })}
        options={[{ value: 'auto', label: x.mapAuto }, { value: 'day', label: x.mapDay }, { value: 'night', label: x.mapNight }]} />
      <PrefSwitch title={s.prefsKeepAwake} hint={s.prefsKeepAwakeHint} value={keepAwake} onChange={setKeepAwake} />
    </Card>
  );
}

const EMPTY: HomeAddress = { line: '', unit: null, city: '', province: 'QC', postal_code: '' };

function Address() {
  const { s, api, locale } = useDriver();
  const x = s.settings;
  const [a, setA] = useState<HomeAddress>();
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    api.homeAddress().then((r) => setA(r.address ?? EMPTY)).catch((e) => setError(errorText(e, locale)));
  }, [api]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!a) return error ? <Banner tone="danger" text={error} /> : <ActivityIndicator />;
  const set = (p: Partial<HomeAddress>) => { setSaved(false); setA({ ...a, ...p }); };
  async function save() {
    setBusy(true); setError(undefined);
    try { setA((await api.setHomeAddress({ ...a!, unit: a!.unit || null })).address); setSaved(true); }
    catch (e) { setError(errorText(e, locale)); } finally { setBusy(false); }
  }
  return (
    <Card>
      <Text style={{ color: colors.muted }}>{x.addressHint}</Text>
      <Field label={x.street} value={a.line} onChangeText={(line) => set({ line })} maxLength={120} autoComplete="street-address" textContentType="streetAddressLine1" />
      <Field label={x.unit} value={a.unit ?? ''} onChangeText={(unit) => set({ unit })} maxLength={20} />
      <Field label={x.city} value={a.city} onChangeText={(city) => set({ city })} maxLength={80} textContentType="addressCity" />
      <View>
        <FieldLabel>{x.province}</FieldLabel>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
          {PROVINCES.map((p) => <Chip key={p} label={p} selected={a.province === p} onPress={() => set({ province: p })} />)}
        </View>
      </View>
      <Field label={x.postal} value={a.postal_code} onChangeText={(postal_code) => set({ postal_code })} maxLength={7} autoCapitalize="characters" autoComplete="postal-code" textContentType="postalCode" />
      {error ? <Banner tone="danger" text={error} /> : saved ? <Banner text={x.saved} /> : null}
      <Button title={x.save} onPress={() => { void save(); }} loading={busy} disabled={!a.line.trim() || !a.city.trim() || !a.postal_code.trim()} />
    </Card>
  );
}
