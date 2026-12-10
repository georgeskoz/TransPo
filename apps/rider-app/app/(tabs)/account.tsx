import { useState } from 'react';
import { router } from 'expo-router';
import { LegalLinks } from '@transpo/ui/src/legal';
import { legalPath } from '@transpo/client';
import { Banner, Button, Card, ContactSettings, DeleteAccount, Field, Label, Screen, Segmented, Title } from '@transpo/ui';
import { useApp } from '@/src/app-context';
import { PaymentCards } from '@/src/payment-cards';

export default function AccountScreen() {
  const { s, locale, setLocale, api, account, setAccount, signOut } = useApp();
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
        <Field label={s.yourName} value={name} onChangeText={(v) => { setName(v); setSaved(false); }} autoComplete="name" />
        <Button title={s.save} onPress={() => save({ full_name: name.trim() })} loading={busy} disabled={!name.trim()} />
        {saved ? <Banner text={s.saved} /> : null}
      </Card>
      {account ? <ContactSettings api={api} s={s} locale={locale === 'en' ? 'en-CA' : 'fr-CA'} account={account} onChanged={setAccount} /> : null}
      <PaymentCards />
      <Card>
        <Label>Langue / Language</Label>
        <Segmented
          value={locale}
          onChange={(l) => { setLocale(l); save({ locale: l === 'en' ? 'en-CA' : 'fr-CA' }).catch(() => undefined); }}
          options={[{ value: 'fr', label: 'Français' }, { value: 'en', label: 'English' }]}
        />
      </Card>
      <Button title={s.signOut} variant="danger" onPress={() => signOut()} />
      <LegalLinks role="rider" market={process.env.EXPO_PUBLIC_MARKET || 'CA-QC'} locale={locale} onOpen={(id) => router.push(legalPath(id) as never)} />
      <DeleteAccount api={api} s={s} locale={locale} />
    </Screen>
  );
}
