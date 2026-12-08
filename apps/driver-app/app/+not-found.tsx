import { Link, Stack } from 'expo-router';
import { Screen, Title, Button } from '@transpo/ui';

export default function NotFound() {
  return (
    <Screen>
      <Stack.Screen options={{ title: '404' }} />
      <Title sub="Cette page n’existe pas / This page doesn’t exist">Oups</Title>
      <Link href="/" asChild><Button title="Accueil / Home" /></Link>
    </Screen>
  );
}
