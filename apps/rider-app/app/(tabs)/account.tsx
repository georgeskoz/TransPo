import { useState } from 'react';
import { Text } from 'react-native';
import { router } from 'expo-router';
import { LegalLinks } from '@transpo/ui/src/legal';
import { errorText, legalPath } from '@transpo/client';
import { Banner, Button, Card, ContactSettings, DeleteAccount, MyRating, Field, Label, Row, Screen, Segmented, Title, colors } from '@transpo/ui';
import { useApp } from '@/src/app-context';
import { PaymentCards } from '@/src/payment-cards';

export default function AccountScreen() {
  const { s, locale, setLocale, api, account, setAccount, signOut } = useApp();
  const [name, setName] = useState(account?.full_name ?? '');
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function save(next: { full_name?: string; locale?: 'fr-CA' | 'en-CA' }) {
    setBusy(true); setError(undefined);
    try {
      const r = await api.auth.updateProfile(next);
      setAccount(r.user);
      setSaved(true);
    } catch (e) { setError(errorText(e, locale)); } finally { setBusy(false); }
  }

  return (
    <Screen>
      <Title>{s.account}</Title>
      <Card>
        {account?.name_locked ? (
          // Also a driver: riders see this name, so only staff change it.
          <><Row label={s.yourName} value={account.full_name ?? '—'} /><Text style={{ color: colors.muted }}>{s.nameLockedRider}</Text></>
        ) : (<>
        <Field label={s.yourName} value={name} onChangeText={(v) => { setName(v); setSaved(false); }} autoComplete="name" />
        <Button title={s.save} onPress={() => save({ full_name: name.trim() })} loading={busy} disabled={!name.trim()} />
        {saved ? <Banner text={s.saved} /> : null}
        {error ? <Banner tone="danger" text={error} /> : null}
        </>)}
      </Card>
      <MyRating api={api} s={s} locale={locale} />
      {account ? <ContactSettings api={api} s={s} locale={locale === 'en' ? 'en-CA' : 'fr-CA'} account={account} onChanged={setAccount} /> : null}
      <PaymentCards />
      <Card>
        <Label>Langue / Language</Label>
        <Segmented
          value={locale}
          onChange={setLocale}
          options={[{ value: 'fr', label: 'Français' }, { value: 'en', label: 'English' }]}
        />
      </Card>
      <Button title={s.signOut} variant="danger" onPress={() => signOut()} />
      <LegalLinks role="rider" market={process.env.EXPO_PUBLIC_MARKET || 'CA-QC'} locale={locale} onOpen={(id) => router.push(legalPath(id) as never)} />
      <DeleteAccount api={api} s={s} locale={locale} />
    </Screen>
  );
}
