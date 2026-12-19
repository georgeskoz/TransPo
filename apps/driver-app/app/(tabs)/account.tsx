import { useState } from 'react';
import { router } from 'expo-router';
import { LegalLinks } from '@transpo/ui/src/legal';
import { driverNumber, legalPath } from '@transpo/client';
import { Banner, Button, Card, ContactSettings, DeleteAccount, MyRating, Field, Label, Row, Screen, Segmented, Title } from '@transpo/ui';
import { stopTracking } from '@/src/background-location';
import { useDriver } from '@/src/driver-context';
import { Payouts } from '@/src/payouts';
import { Earnings } from '@/src/earnings';
import { VehicleCard } from '@/src/vehicle';
import { SeatsCard } from '@/src/seats';

export default function AccountScreen() {
  const { s, locale, setLocale, api, account, setAccount, driver, signOut } = useDriver();
  const [name, setName] = useState(account?.full_name ?? '');
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  async function save(next: { full_name?: string; locale?: 'fr-CA' | 'en-CA' }) {
    setBusy(true);
    try {
      const r = await api.auth.updateProfile(next);
      setAccount(r.user);
      setSaved(true);
    } finally { setBusy(false); }
  }

  return (
    <Screen>
      <Title>{s.account}</Title>
      <Card>
        {driver?.fleet_number != null ? <Row label={s.driverId} value={`#${driverNumber(driver.fleet_number)}`} /> : null}
        {driver ? <Row label={s.status} value={s[driver.status]} /> : null}
        <Field label={s.yourName} value={name} onChangeText={(v) => { setName(v); setSaved(false); }} autoComplete="name" />
        <Button title={s.save} onPress={() => save({ full_name: name.trim() })} loading={busy} disabled={!name.trim()} />
        {saved ? <Banner text={s.saved} /> : null}
      </Card>
      <MyRating api={api} s={s} locale={locale} />
      {account ? <ContactSettings api={api} s={s} locale={locale === 'en' ? 'en-CA' : 'fr-CA'} account={account} onChanged={setAccount} /> : null}
      {driver ? <Earnings /> : null}
      {driver ? <Payouts /> : null}
      {driver?.driver_class === 'taxi_and_delivery' && !api.demo ? <VehicleCard /> : null}
      {driver?.driver_class === 'taxi_and_delivery' ? <SeatsCard /> : null}
      <Card>
        <Label>Langue / Language</Label>
        <Segmented
          value={locale}
          onChange={setLocale}
          options={[{ value: 'fr', label: 'Français' }, { value: 'en', label: 'English' }]}
        />
      </Card>
      <Button title={s.signOut} variant="danger" onPress={() => signOut()} />
      <LegalLinks role="driver" market={process.env.EXPO_PUBLIC_MARKET || 'CA-QC'} locale={locale} onOpen={(id) => router.push(legalPath(id) as never)} />
      <DeleteAccount api={api} s={s} locale={locale} driver onDeleted={() => stopTracking()} />
    </Screen>
  );
}
