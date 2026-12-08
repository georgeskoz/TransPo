import { Card, Label, Screen, Segmented, Title } from '@transpo/ui';
import { useDriver } from '@/src/driver-context';

export default function AccountScreen() {
  const { s, locale, setLocale } = useDriver();
  return (
    <Screen>
      <Title>{s.account}</Title>
      <Card>
        <Label>Langue / Language</Label>
        <Segmented value={locale} onChange={setLocale} options={[{ value: 'fr', label: 'Français' }, { value: 'en', label: 'English' }]} />
      </Card>
    </Screen>
  );
}
