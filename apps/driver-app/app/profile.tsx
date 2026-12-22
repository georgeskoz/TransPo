import { Text, View } from 'react-native';
import { router } from 'expo-router';
import { LegalLinks } from '@transpo/ui/src/legal';
import { driverNumber, legalPath } from '@transpo/client';
import { Button, Card, ContactSettings, DeleteAccount, MyRating, Label, PersonPhoto, Row, Screen, Segmented, colors } from '@transpo/ui';
import { stopTracking } from '@/src/background-location';
import { useDriver } from '@/src/driver-context';

/** Profile: the name and photo are read-only (riders see them; only staff change them, in the portal). */
export default function AccountScreen() {
  const { s, locale, setLocale, api, account, setAccount, driver, signOut } = useDriver();
  return (
    <Screen>
      <Card>
        <View style={{ alignItems: 'center', gap: 8 }}>
          <PersonPhoto uri={api.mediaUrl(driver?.photo_url)} name={account?.full_name} size={96} />
          <Text style={{ fontSize: 20, fontWeight: '800', color: colors.ink }}>{account?.full_name ?? '—'}</Text>
        </View>
        {driver?.fleet_number != null ? <Row label={s.driverId} value={`#${driverNumber(driver.fleet_number)}`} /> : null}
        {driver ? <Row label={s.status} value={s[driver.status]} /> : null}
        <Text style={{ color: colors.muted }}>{s.nameLocked}{driver && !driver.photo_url ? ` ${s.photoMissing}` : ''}</Text>
      </Card>
      <MyRating api={api} s={s} locale={locale} />
      {account ? <ContactSettings api={api} s={s} locale={locale === 'en' ? 'en-CA' : 'fr-CA'} account={account} onChanged={setAccount} /> : null}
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
