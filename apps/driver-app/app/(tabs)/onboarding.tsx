import { useEffect, useState } from 'react';
import { Switch, Text, View } from 'react-native';
import { Banner, Button, Card, Chip, Field as TextField, FieldLabel, Screen, Segmented, Title, colors } from '@transpo/ui';
import { localize, validateSubmission, type Field, type FieldError, type OnboardingSchema, type SubmissionValue } from '@transpo/onboarding';
import { PLACES } from '@transpo/client';
import qcTaxi from '@transpo/onboarding/schemas/ca-qc.taxi_and_delivery.json';
import ottawaTaxi from '@transpo/onboarding/schemas/ca-on-ottawa.taxi_and_delivery.json';
import courier from '@transpo/onboarding/schemas/ca.delivery_only.json';
import { useDriver } from '@/src/driver-context';

type DriverClass = 'taxi_and_delivery' | 'delivery_only';

/** Offline copies of the forms, used in demo mode or if the API is unreachable. */
function bundled(region: 'QC' | 'ON', cls: DriverClass): OnboardingSchema {
  if (cls === 'delivery_only') return courier as OnboardingSchema;
  return (region === 'QC' ? qcTaxi : ottawaTaxi) as OnboardingSchema;
}

/**
 * Renders the onboarding form the server sends for the driver's city and class.
 * Admins change fields from the portal; no app release needed.
 */
export default function OnboardingScreen() {
  const { s, locale, api } = useDriver();
  const [region, setRegion] = useState<'QC' | 'ON'>('QC');
  const [cls, setCls] = useState<DriverClass>('taxi_and_delivery');
  const [schema, setSchema] = useState<OnboardingSchema>(bundled('QC', 'taxi_and_delivery'));
  const [values, setValues] = useState<Record<string, SubmissionValue>>({});
  const [errors, setErrors] = useState<FieldError[]>([]);
  const [sent, setSent] = useState(false);

  useEffect(() => {
    setValues({}); setErrors([]); setSent(false);
    const at = PLACES.find((p) => p.side === region)!;
    if (api.demo) { setSchema(bundled(region, cls)); return; }
    api.onboardingSchema(at, cls).then(setSchema).catch(() => setSchema(bundled(region, cls)));
  }, [region, cls, api]);

  const set = (key: string, v: SubmissionValue) => setValues((x) => ({ ...x, [key]: v }));
  const errorFor = (key: string) => {
    const e = errors.find((x) => x.key === key);
    return e ? s.errors[e.code] : undefined;
  };

  async function submit() {
    const errs = validateSubmission(schema, values);
    setErrors(errs);
    if (errs.length) return;
    if (!api.demo) {
      const at = PLACES.find((p) => p.side === region)!;
      const r = await api.submitOnboarding(at, cls, values);
      setErrors(r.errors);
      if (r.errors.length) return;
    }
    setSent(true);
  }

  function renderField(f: Field) {
    const label = `${localize(f.label, locale)}${f.required ? ' *' : ''}`;
    const v = values[f.key];
    switch (f.input_type) {
      case 'checkbox':
        return (
          <View key={f.key} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 12 }}>
            <Switch value={v === true} onValueChange={(x) => set(f.key, x)} accessibilityLabel={label} />
            <Text style={{ flex: 1, fontSize: 15 }}>{label}</Text>
            {errorFor(f.key) ? <Text style={{ color: colors.danger }}>!</Text> : null}
          </View>
        );
      case 'select':
        return (
          <View key={f.key} style={{ marginBottom: 12 }}>
            <FieldLabel>{label}</FieldLabel>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              {(f.validation?.options ?? []).map((o) => <Chip key={o} label={o} selected={v === o} onPress={() => set(f.key, o)} />)}
            </View>
            {errorFor(f.key) ? <Text style={{ color: colors.danger, marginTop: 4 }}>{errorFor(f.key)}</Text> : null}
          </View>
        );
      case 'file_upload': {
        const done = typeof v === 'object' && v !== null;
        return (
          <View key={f.key} style={{ marginBottom: 12 }}>
            <FieldLabel>{label}</FieldLabel>
            {/* TODO: camera/document picker + signed upload URL; OCR runs server-side. */}
            <Button
              variant="secondary"
              title={done ? `✓ ${s.uploaded}` : `📷 ${s.upload}`}
              onPress={() => set(f.key, { storage_key: `local/${f.key}`, issued_at: new Date().toISOString().slice(0, 10) })}
            />
            {errorFor(f.key) ? <Text style={{ color: colors.danger, marginTop: 4 }}>{errorFor(f.key)}</Text> : null}
          </View>
        );
      }
      default:
        return (
          <TextField key={f.key} label={label} value={typeof v === 'string' ? v : ''} onChangeText={(x) => set(f.key, x)}
            autoCapitalize="characters" error={errorFor(f.key)} />
        );
    }
  }

  return (
    <Screen>
      <Title sub={schema.jurisdiction_code}>{s.onboarding}</Title>
      <Card>
        <Segmented value={region} onChange={setRegion} options={[{ value: 'QC', label: 'Gatineau (QC)' }, { value: 'ON', label: 'Ottawa (ON)' }]} />
        <Segmented value={cls} onChange={setCls} options={[
          { value: 'taxi_and_delivery', label: `${s.taxi} + ${s.parcel}`, accent: colors.taxi },
          { value: 'delivery_only', label: s.parcel, accent: colors.parcel },
        ]} />
      </Card>

      {schema.sections.map((sec) => (
        <Card key={sec.id}>
          <Text style={{ fontSize: 18, fontWeight: '800', marginBottom: 8 }}>{localize(sec.title, locale)}</Text>
          {sec.fields.map(renderField)}
        </Card>
      ))}

      {errors.length ? <Banner tone="danger" text={`${errors.length} × ${s.errors.required.toLowerCase()} / ${s.errors.pattern.toLowerCase()}`} /> : null}
      {sent ? <Banner text={`✓ ${s.pending_review}`} /> : null}
      <Button title={s.submit} onPress={submit} disabled={sent} />
    </Screen>
  );
}
