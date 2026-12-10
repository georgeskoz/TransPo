import { useEffect, useState } from 'react';
import { Text } from 'react-native';
import { Banner, Button, Card, Field, Label, Segmented, colors } from '@transpo/ui';
import { ApiError, errorText, type DriverVehicle, type VehicleInput } from '@transpo/client';
import { useDriver } from './driver-context';

const FR = {
    title: 'Mon automobile (courses au Québec)',
    hint: "Au Québec, TransPo doit garder l'autorisation de chaque automobile qui fait des courses. TransPo vérifie ces renseignements avant vos premières courses à Gatineau.",
    licence: 'Numéro de dossier du permis de conduire', owner: 'Propriétaire (nom)', ownerId: 'No de client SAAQ ou NEQ du propriétaire',
    record: "No de dossier du certificat d'immatriculation", plate: 'Plaque', vin: 'NIV (17 caractères)', make: 'Marque', model: 'Modèle',
    year: 'Année', odometer: 'Odomètre (km)', engine: 'Motorisation', save: 'Envoyer pour vérification',
    pending: 'En attente de vérification par TransPo.', registered: 'Automobile inscrite. Vous pouvez faire des courses au Québec.',
    struck_off: 'Automobile radiée du registre. Inscrivez une autre automobile.', invalid: 'Vérifiez les champs (NIV : 17 caractères, sans I, O ni Q).',
    taken: 'Cette automobile est déjà inscrite par un autre chauffeur.',
};
const EN: typeof FR = {
    title: 'My car (Quebec rides)',
    hint: "In Quebec TransPo must keep the authorization of every car that takes rides. TransPo checks these details before your first Gatineau rides.",
    licence: "Driver's licence file number", owner: 'Owner (name)', ownerId: "Owner's SAAQ client number or NEQ",
    record: 'Registration certificate record number', plate: 'Plate', vin: 'VIN (17 characters)', make: 'Make', model: 'Model',
    year: 'Year', odometer: 'Odometer (km)', engine: 'Engine', save: 'Send for verification',
    pending: 'Waiting for TransPo to verify it.', registered: 'Car registered. You can take Quebec rides.',
    struck_off: 'This car was struck off the register. Add another car.', invalid: 'Check the fields (VIN: 17 characters, no I, O or Q).',
    taken: 'Another driver already registered this car.',
};
const T = { fr: FR, en: EN };
const ENGINES: { value: DriverVehicle['engine_type']; fr: string; en: string }[] = [
  { value: 'gasoline', fr: 'Essence', en: 'Gas' }, { value: 'hybrid', fr: 'Hybride', en: 'Hybrid' },
  { value: 'plug_in_hybrid', fr: 'Hybride rech.', en: 'Plug-in' }, { value: 'electric', fr: 'Électrique', en: 'Electric' },
];

/** The car and licence file number the CTQ registers and trip reports need. */
export function VehicleCard() {
  const { api, locale } = useDriver();
  const t = T[locale];
  const [v, setV] = useState<Partial<Record<keyof VehicleInput, string>>>({ engine_type: 'gasoline' });
  const [status, setStatus] = useState<DriverVehicle['status'] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    api.myVehicle().then((r) => {
      if (r.vehicle) {
        const x = r.vehicle;
        setV({ owner_name: x.owner_name, owner_identifier: x.owner_identifier ?? '', registration_record_number: x.registration_record_number ?? '',
          plate: x.plate, vin: x.vin, make: x.make, model: x.model, model_year: String(x.model_year), odometer_km: x.odometer_km == null ? '' : String(x.odometer_km),
          engine_type: x.engine_type, licence_file_number: r.licence_file_number ?? '' });
        setStatus(x.status);
      } else if (r.licence_file_number) setV((p) => ({ ...p, licence_file_number: r.licence_file_number! }));
    }).catch(() => undefined);
  }, [api]);

  const set = (k: keyof VehicleInput) => (val: string) => setV((p) => ({ ...p, [k]: val }));
  async function save() {
    setBusy(true); setError(undefined);
    try {
      const r = await api.saveVehicle({
        owner_name: v.owner_name ?? '', owner_identifier: v.owner_identifier || undefined, registration_record_number: v.registration_record_number || undefined,
        plate: v.plate ?? '', vin: v.vin ?? '', make: v.make ?? '', model: v.model ?? '', model_year: Number(v.model_year),
        odometer_km: v.odometer_km ? Number(v.odometer_km) : undefined, engine_type: (v.engine_type ?? 'gasoline') as DriverVehicle['engine_type'],
        licence_file_number: v.licence_file_number || undefined,
      });
      setStatus(r.vehicle.status);
    } catch (e) {
      setError(e instanceof ApiError && e.status === 409 ? t.taken : e instanceof ApiError && e.status === 400 ? t.invalid : errorText(e, locale));
    } finally { setBusy(false); }
  }

  const ready = v.owner_name && v.plate && v.vin && v.make && v.model && v.model_year && v.licence_file_number;
  return (
    <Card>
      <Label>{t.title}</Label>
      <Text style={{ color: colors.muted }}>{t.hint}</Text>
      {status ? <Banner text={t[status]} tone={status === 'struck_off' ? 'danger' : 'info'} /> : null}
      <Field label={t.licence} value={v.licence_file_number ?? ''} onChangeText={set('licence_file_number')} autoCapitalize="characters" />
      <Field label={t.owner} value={v.owner_name ?? ''} onChangeText={set('owner_name')} />
      <Field label={t.ownerId} value={v.owner_identifier ?? ''} onChangeText={set('owner_identifier')} autoCapitalize="characters" />
      <Field label={t.record} value={v.registration_record_number ?? ''} onChangeText={set('registration_record_number')} autoCapitalize="characters" />
      <Field label={t.plate} value={v.plate ?? ''} onChangeText={set('plate')} autoCapitalize="characters" />
      <Field label={t.vin} value={v.vin ?? ''} onChangeText={set('vin')} autoCapitalize="characters" maxLength={17} />
      <Field label={t.make} value={v.make ?? ''} onChangeText={set('make')} />
      <Field label={t.model} value={v.model ?? ''} onChangeText={set('model')} />
      <Field label={t.year} value={v.model_year ?? ''} onChangeText={set('model_year')} keyboardType="number-pad" maxLength={4} />
      <Field label={t.odometer} value={v.odometer_km ?? ''} onChangeText={set('odometer_km')} keyboardType="number-pad" />
      <Label>{t.engine}</Label>
      <Segmented value={v.engine_type ?? 'gasoline'} onChange={set('engine_type')} options={ENGINES.map((e) => ({ value: e.value, label: e[locale] }))} />
      <Button title={t.save} onPress={save} loading={busy} disabled={!ready} />
      {error ? <Banner text={error} tone="danger" /> : null}
    </Card>
  );
}
