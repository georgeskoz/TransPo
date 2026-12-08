import { useEffect, useState } from 'react';
import { Switch, Text, View } from 'react-native';
import { Banner, Button, Card, Chip, Field as TextField, FieldLabel, Screen, Segmented, Title, colors } from '@transpo/ui';
import { localize, validateSubmission, type Field, type FieldError, type OnboardingSchema, type SubmissionValue } from '@transpo/onboarding';
import { PLACES, type DriverDocument } from '@transpo/client';
import qcTaxi from '@transpo/onboarding/schemas/ca-qc.taxi_and_delivery.json';
import ottawaTaxi from '@transpo/onboarding/schemas/ca-on-ottawa.taxi_and_delivery.json';
import courier from '@transpo/onboarding/schemas/ca.delivery_only.json';
import { useDriver } from '@/src/driver-context';
import { DocumentCapture, type Captured } from '@/src/document-capture';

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
  const [captured, setCaptured] = useState<Record<string, Captured>>({});
  const [docs, setDocs] = useState<DriverDocument[]>([]);
  const [submitError, setSubmitError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setValues({}); setErrors([]); setSent(false); setCaptured({}); setSubmitError(undefined);
    const at = PLACES.find((p) => p.side === region)!;
    if (api.demo) { setSchema(bundled(region, cls)); return; }
    api.onboardingSchema(at, cls).then(setSchema).catch(() => setSchema(bundled(region, cls)));
  }, [region, cls, api]);

  // Review status of documents already sent (approved / being verified / rejected with a reason).
  const loadDocs = () => { if (!api.demo) api.myDocuments().then(setDocs).catch(() => undefined); };
  useEffect(loadDocs, [api]);
  // Documents already on file (being verified or approved) count as provided; only missing or
  // rejected ones need a new photo.
  useEffect(() => {
    const onFile = docs.filter((d) => d.jurisdiction_code === schema.jurisdiction_code && d.storage_key
      && (d.verified_status === 'pending' || d.verified_status === 'verified'));
    if (!onFile.length) return;
    setValues((x) => {
      const next = { ...x };
      for (const d of onFile) if (!(d.permit_type in next)) next[d.permit_type] = { storage_key: d.storage_key!, issued_at: d.issued_at ?? undefined };
      return next;
    });
  }, [docs, schema.jurisdiction_code]);
  const statusFor = (key: string) => docs.find((d) => d.permit_type === key && d.jurisdiction_code === schema.jurisdiction_code);

  const set = (key: string, v: SubmissionValue) => setValues((x) => ({ ...x, [key]: v }));
  const errorFor = (key: string) => {
    const e = errors.find((x) => x.key === key);
    return e ? s.errors[e.code] : undefined;
  };

  async function submit() {
    const errs = validateSubmission(schema, values);
    setErrors(errs);
    setSubmitError(undefined);
    if (errs.length) return;
    if (!api.demo) {
      const at = PLACES.find((p) => p.side === region)!;
      setSubmitting(true);
      try {
        const r = await api.submitOnboarding(at, cls, values);
        setErrors(r.errors);
        if (r.errors.length) return;
        loadDocs();
      } catch (e) {
        setSubmitError((e as { code?: string }).code === 'driver_class_mismatch' ? s.taxiLockedDelivery : s.uploadFailed);
        return;
      } finally {
        setSubmitting(false);
      }
    }
    setSent(true);
  }

  const fileValue = (key: string) => {
    const v = values[key];
    return typeof v === 'object' && v ? v : undefined;
  };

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
        const current = fileValue(f.key);
        // Fields with an age limit (police checks, driving abstracts) need the date on the document.
        const needsDate = !!f.validation?.max_age_days;
        return (
          <View key={f.key}>
            <DocumentCapture
              fieldKey={f.key}
              label={label}
              value={captured[f.key]}
              status={statusFor(f.key)}
              error={errorFor(f.key)}
              onUploaded={(c) => {
                setCaptured((x) => ({ ...x, [f.key]: c }));
                set(f.key, { storage_key: c.storage_key, issued_at: current?.issued_at ?? (needsDate ? undefined : new Date().toISOString().slice(0, 10)) });
              }}
            />
            {needsDate && current && captured[f.key] ? (
              <TextField label={s.issuedOn} value={current.issued_at ?? ''} keyboardType="numbers-and-punctuation" placeholder="2026-12-01"
                onChangeText={(x) => set(f.key, { ...current, issued_at: x })} />
            ) : null}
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
      {submitError ? <Banner tone="danger" text={submitError} /> : null}
      {sent ? <Banner text={`✓ ${s.pending_review}`} /> : null}
      <Button title={s.submit} onPress={submit} disabled={sent} loading={submitting} />
    </Screen>
  );
}
