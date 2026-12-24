import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Card, Checkbox, Divider, colors } from '@transpo/ui';
import { legalPath, money, type Place, type ProofRequired, type QuoteResponse } from '@transpo/client';
import { useApp } from './app-context';
import { QuoteSummary } from './components';
import { proofNote, type StopForm } from './delivery-stop';

export interface SpeedQuotes { standard: QuoteResponse; express: QuoteResponse }

/** Last step before ordering: the whole delivery at a glance, both speeds with their price, and the package rules. */
export function DeliveryReview({ from, to, pickup, dropoff, proof, parcel, quotes, express, onExpress, onEdit, agreed, onAgree }: {
  from: Place; to: Place; pickup: StopForm; dropoff: StopForm; proof: ProofRequired;
  /** "2 boxes · Small · 3 kg", and what is inside. */
  parcel: { summary: string; contents: string };
  quotes: SpeedQuotes; express: boolean; onExpress: (v: boolean) => void;
  onEdit: (step: 'stops' | 'parcel') => void;
  agreed: boolean; onAgree: (v: boolean) => void;
}) {
  const { s, locale } = useApp();
  const router = useRouter();
  const t = s.send;
  const [details, setDetails] = useState(false);
  const quote = express ? quotes.express : quotes.standard;
  const surge = quote.estimate.surge_multiplier ?? 1;
  const lines = (x: StopForm) => [x.place && t.places[x.place], x.unit.trim(), t.spots[x.spot]].filter(Boolean).join(' · ');
  return (
    <>
      <Card style={{ gap: 0, paddingVertical: 4 }}>
        <Line icon="ellipse" title={from.label} sub={[lines(pickup), pickup.name.trim()].join(' · ')} note={pickup.notes.trim()} add={t.addNotes} label={`${s.change}: ${t.pickup}`} onPress={() => onEdit('stops')} />
        <Divider />
        <Line icon="square" title={to.label} sub={[lines(dropoff), dropoff.name.trim()].join(' · ')} note={dropoff.notes.trim()} add={t.addNotes} label={`${s.change}: ${t.dropoff}`} onPress={() => onEdit('stops')} />
        <Divider />
        <Line icon="cube" title={parcel.summary} sub={parcel.contents} label={`${s.change}: ${t.package}`} onPress={() => onEdit('parcel')} />
      </Card>
      <Text style={{ color: colors.muted }}>{proofNote(proof, s)}</Text>

      <Heading text={t.speed} />
      <Card style={{ gap: 0, paddingVertical: 4 }}>
        <Speed title={t.standard} hint={t.standardHint} price={money(quotes.standard.estimate.total_cents, locale)} selected={!express} onPress={() => onExpress(false)} />
        <Divider />
        <Speed title={s.express} hint={t.expressHint} price={money(quotes.express.estimate.total_cents, locale)} selected={express} onPress={() => onExpress(true)} />
      </Card>
      <Text style={{ color: colors.muted, fontSize: 13 }}>{t.notGuaranteed} {surge > 1 ? `${s.busyPricing}${surge.toFixed(1)}` : ''}</Text>

      <Pressable onPress={() => setDetails(!details)} accessibilityRole="button" accessibilityState={{ expanded: details }} hitSlop={6}
        style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4 }}>
        <Text style={{ flex: 1, fontSize: 16, fontWeight: '700', color: colors.ink }}>{t.priceDetails}</Text>
        <Text style={{ color: colors.muted }}>{money(quote.estimate.total_cents, locale)}, {t.taxesIn}</Text>
        <Ionicons name={details ? 'chevron-up' : 'chevron-down'} size={18} color={colors.muted} />
      </Pressable>
      {details ? (
        <>
          <QuoteSummary q={quote} />
          <Text style={{ color: colors.muted, fontSize: 13 }}>{t.priceHow} {s.holdHint}</Text>
        </>
      ) : null}

      <Heading text={t.rules} />
      <Card style={{ gap: 10 }}>
        {t.rulesList.map((text) => (
          <View key={text} style={{ flexDirection: 'row', gap: 10 }}>
            <Ionicons name="checkmark-circle" size={20} color={colors.parcel} />
            <Text style={{ flex: 1, fontSize: 15, color: colors.ink }}>{text}</Text>
          </View>
        ))}
        <Rule title={t.prohibited} text={t.prohibitedText} />
        <Rule title={t.noAnswer} text={t.noAnswerText} />
        <Text accessibilityRole="link" onPress={() => router.push(legalPath('terms-rider') as never)} style={{ color: colors.brand, fontWeight: '600', paddingVertical: 4 }}>{t.terms}</Text>
        <Divider />
        <Checkbox checked={agreed} onChange={onAgree} label={s.handover.declare} />
      </Card>
      <Text style={{ color: colors.muted, fontSize: 13 }}>{t.tipLater}</Text>
    </>
  );
}

function Heading({ text }: { text: string }) {
  return <Text accessibilityRole="header" style={{ fontSize: 20, fontWeight: '800', color: colors.ink, marginTop: 8 }}>{text}</Text>;
}

function Rule({ title, text }: { title: string; text: string }) {
  return (
    <View>
      <Text style={{ fontSize: 15, fontWeight: '700', color: colors.ink }}>{title}</Text>
      <Text style={{ fontSize: 14, color: colors.muted }}>{text}</Text>
    </View>
  );
}

function Line({ icon, title, sub, note, add, label, onPress }: {
  icon: React.ComponentProps<typeof Ionicons>['name']; title: string; sub: string; note?: string;
  /** Shown as a link when there is no note yet. */
  add?: string; label: string; onPress: () => void;
}) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8 }}>
      <Ionicons name={icon} size={16} color={colors.ink} />
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ fontSize: 16, fontWeight: '700', color: colors.ink }}>{title}</Text>
        <Text style={{ fontSize: 14, color: colors.muted }}>{sub}</Text>
        {note ? <Text style={{ fontSize: 14, color: colors.ink }}>{note}</Text> : add ? <Text style={{ fontSize: 14, fontWeight: '600', color: colors.brand }}>{add}</Text> : null}
      </View>
      <Ionicons name="chevron-forward" size={18} color={colors.muted} />
    </Pressable>
  );
}

function Speed({ title, hint, price, selected, onPress }: { title: string; hint: string; price: string; selected: boolean; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="radio" accessibilityState={{ checked: selected }} accessibilityLabel={`${title}, ${price}`}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10 }}>
      <Ionicons name={selected ? 'radio-button-on' : 'radio-button-off'} size={24} color={selected ? colors.brand : colors.muted} />
      <View style={{ flex: 1 }}>
        <Text style={{ fontSize: 16, fontWeight: '700', color: colors.ink }}>{title}</Text>
        <Text style={{ fontSize: 13, color: colors.muted }}>{hint}</Text>
      </View>
      <Text style={{ fontSize: 17, fontWeight: '800', color: colors.ink }}>{price}</Text>
    </Pressable>
  );
}
