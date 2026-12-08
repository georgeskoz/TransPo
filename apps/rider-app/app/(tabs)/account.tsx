import { Card, Label, Screen, Segmented, Title } from '@transpo/ui';
import { useApp } from '@/src/app-context';

export default function AccountScreen() {
  const { s, locale, setLocale } = useApp();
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
