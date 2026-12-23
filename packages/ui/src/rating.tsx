/**
 * Ratings in both apps: the 1-5 star prompt after a trip (the rider rates the driver, the driver rates the
 * customer), with reasons to choose from under 5 stars (lists edited in the portal), and a small badge with someone's average ("★ 4.8", or "New" until 3 ratings).
 */
import React, { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { errorText, type Locale, type PublicRating, type RatingReason, type Strings, type TransPoClient } from '@transpo/client';
import { Banner, Button, Card, Field, Label, colors } from './index';

export interface RatingPromptProps {
  api: TransPoClient;
  s: Strings;
  locale: Locale;
  tripId: string;
  /** The question above the stars. */
  prompt: string;
  /** Label of the optional comment (comments are read by staff only). */
  commentLabel: string;
  /** Called once the rating is saved (or was already given). */
  onDone?: () => void;
  /** Shows a "Skip" link that calls this. */
  onSkip?: () => void;
}

export function RatingPrompt({ api, s, locale, tripId, prompt, commentLabel, onDone, onSkip }: RatingPromptProps) {
  const [stars, setStars] = useState(0);
  const [comment, setComment] = useState('');
  const [reasons, setReasons] = useState<RatingReason[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string>();

  // Without the list (older server, no signal) people can still rate and comment.
  const under5 = stars > 0 && stars < 5;
  React.useEffect(() => {
    if (!under5) return;
    let gone = false;
    api.ratingReasons().then((r) => { if (!gone) setReasons(r.reasons); }).catch(() => undefined);
    return () => { gone = true; };
  }, [api, under5]);
  const toggle = (id: string) => setPicked((l) => (l.includes(id) ? l.filter((x) => x !== id) : [...l, id]));

  async function send() {
    setBusy(true); setError(undefined);
    try {
      await api.rateTrip(tripId, stars, comment.trim() || undefined, under5 ? picked : undefined);
      setDone(true); onDone?.();
    } catch (e) {
      if ((e as { code?: string }).code === 'already_rated') { setDone(true); onDone?.(); } else setError(errorText(e, locale));
    } finally { setBusy(false); }
  }

  if (done) return <Banner text={s.rateThanks} />;
  return (
    <View style={{ gap: 8 }}>
      <Label>{prompt}</Label>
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
          {under5 && reasons.length ? (
            <>
              <Text style={{ color: colors.muted }}>{s.rateReasons}</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {reasons.map((r) => {
                  const on = picked.includes(r.id);
                  return (
                    <Pressable key={r.id} onPress={() => toggle(r.id)} accessibilityRole="checkbox" accessibilityState={{ checked: on }}
                      style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: 14, borderRadius: 22, borderWidth: 1.5,
                        borderColor: on ? colors.brand : colors.line, backgroundColor: on ? colors.brand : colors.card }}>
                      <Text style={{ fontWeight: '600', color: on ? '#fff' : colors.ink }}>{locale === 'en' ? r.en : r.fr}</Text>
                    </Pressable>
                  );
                })}
              </View>
            </>
          ) : null}
          <Field label={commentLabel} value={comment} onChangeText={setComment} maxLength={500} multiline />
          <Button title={s.rateSend} onPress={send} loading={busy} />
        </>
      ) : null}
      {onSkip && stars === 0 ? (
        <Pressable onPress={onSkip} accessibilityRole="button" hitSlop={8}>
          <Text style={{ color: colors.muted, textAlign: 'center', textDecorationLine: 'underline' }}>{s.rateSkip}</Text>
        </Pressable>
      ) : null}
      {error ? <Banner tone="danger" text={error} /> : null}
    </View>
  );
}

/** "★ 4.8" or "New" (fewer than 3 ratings). */
export function ratingText(r: PublicRating | null | undefined, s: Strings, locale: Locale): string {
  if (!r || r.average == null) return s.ratingNew;
  return `★ ${r.average.toLocaleString(locale === 'en' ? 'en-CA' : 'fr-CA', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}`;
}

/** A small pill with someone's average, e.g. on the driver's offer card or the rider's trip. */
export function RatingBadge({ label, rating, s, locale }: { label: string; rating: PublicRating | null | undefined; s: Strings; locale: Locale }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }} accessibilityLabel={`${label} ${ratingText(rating, s, locale)}`}>
      <Text style={{ color: colors.muted }}>{label}</Text>
      <Text style={{ fontWeight: '700', color: rating?.average != null ? '#B45309' : colors.muted }}>{ratingText(rating, s, locale)}</Text>
    </View>
  );
}

/** Account tab: the person's own average (as a customer in the rider app, as a driver in the driver app). */
export function MyRating({ api, s, locale }: { api: TransPoClient; s: Strings; locale: Locale }) {
  const [r, setR] = useState<PublicRating | null>();
  React.useEffect(() => { api.myRating().then(setR).catch(() => setR(null)); }, [api]);
  if (r === undefined || r === null) return null;
  return (
    <Card>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
        <Label>{s.yourRating}</Label>
        <Text style={{ fontSize: 20, fontWeight: '800', color: r.average != null ? '#B45309' : colors.muted }}>{ratingText(r, s, locale)}</Text>
      </View>
      <Text style={{ color: colors.muted }}>{r.average != null ? s.ratingCount(r.count) : s.ratingFewYet}</Text>
    </Card>
  );
}
