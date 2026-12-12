import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { Banner, Button, Field, Label, colors } from '@transpo/ui';
import { errorText } from '@transpo/client';
import { useApp } from './app-context';

/**
 * After the ride, for every trip (card or cash): the rider rates the driver from 1 to 5 stars, with an
 * optional comment. Once per trip; staff see ratings on the driver's page in the admin portal.
 */
export function RatePrompt({ tripId }: { tripId: string }) {
  const { s, api, locale } = useApp();
  const [stars, setStars] = useState(0);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string>();

  async function send() {
    setBusy(true); setError(undefined);
    try {
      await api.rateTrip(tripId, stars, comment.trim() || undefined);
      setDone(true);
    } catch (e) {
      if ((e as { code?: string }).code === 'already_rated') setDone(true); else setError(errorText(e, locale));
    } finally { setBusy(false); }
  }

  if (done) return <Banner text={s.rateThanks} />;
  return (
    <View style={{ gap: 8 }}>
      <Label>{s.ratePrompt}</Label>
      <View style={{ flexDirection: 'row', justifyContent: 'center', gap: 6 }}>
        {[1, 2, 3, 4, 5].map((n) => (
          <Pressable key={n} onPress={() => { setStars(n); setError(undefined); }} accessibilityRole="button"
            accessibilityLabel={s.rateStars(n)} accessibilityState={{ selected: stars === n }} hitSlop={6}>
            <Text style={{ fontSize: 36, color: n <= stars ? '#F59E0B' : colors.muted }}>{n <= stars ? '★' : '☆'}</Text>
          </Pressable>
        ))}
      </View>
      {stars > 0 ? (
        <>
          <Field label={s.rateComment} value={comment} onChangeText={setComment} maxLength={500} multiline />
          <Button title={s.rateSend} onPress={send} loading={busy} />
        </>
      ) : null}
      {error ? <Banner tone="danger" text={error} /> : null}
    </View>
  );
}
