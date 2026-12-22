import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, Keyboard, Linking, Platform, Pressable, Text, TextInput, View } from 'react-native';
import { Banner, Button, Field, colors } from '@transpo/ui';
import { errorText, money, type LiveTrip, type Locale, type StreetHailPayment, type Strings, type TransPoClient } from '@transpo/client';
import type { GeoPlace, LatLng, Suggestion } from '@transpo/geo';
import { useDriver } from './driver-context';
import { parseCents } from './money-input';

/**
 * After a street hail ends (the passenger has no TransPo account): the QR code of the pay page,
 * where they pick a tip and pay by card, Apple Pay or Google Pay; the screen turns to "Paid" by
 * itself. "They pay cash instead" closes the card page and records cash. After payment, cash or
 * card, the driver sends the receipt by email or text; the QR code is one tap away, not in the way.
 */
export function StreetHailPay({ trip, api, s, locale, onDone }: { trip: LiveTrip; api: TransPoClient; s: Strings; locale: Locale; onDone: () => void }) {
  const [v, setV] = useState<StreetHailPayment>();
  const [error, setError] = useState<string>();
  const [cash, setCash] = useState(false);
  const [cashText, setCashText] = useState('');
  const [busy, setBusy] = useState(false);
  const paid = v?.status === 'paid_card' || v?.status === 'paid_cash';

  useEffect(() => {
    let gone = false;
    let t: ReturnType<typeof setTimeout>;
    const load = async () => {
      try {
        const r = await api.streetHail(trip.id);
        if (gone) return;
        setV(r); setError(undefined);
        if (r.status === 'paid_card' || r.status === 'paid_cash') return;
      } catch (e) { if (!gone) setError(errorText(e, locale)); }
      if (!gone) t = setTimeout(() => { void load(); }, 3000);
    };
    void load();
    return () => { gone = true; clearTimeout(t); };
  }, [api, trip.id, locale]);

  const cents = cashText ? parseCents(cashText) : v?.charged_cents ?? null;
  async function payCash() {
    if (cents == null) return;
    setBusy(true); setError(undefined);
    try { setV(await api.streetHailCash(trip.id, cents)); setCash(false); }
    catch (e) { setError(errorText(e, locale)); }
    finally { setBusy(false); }
  }

  if (!v) return <View style={{ padding: 16, alignItems: 'center' }}>{error ? <Banner tone="danger" text={error} /> : <ActivityIndicator />}</View>;
  return (
    <View style={{ gap: 10, alignItems: 'stretch' }}>
      <Text style={{ fontSize: 15, fontWeight: '700', color: colors.muted, textAlign: 'center' }}>{s.streetHailTitle}</Text>
      {paid ? (
        <>
          <Text style={{ fontSize: 26, fontWeight: '900', color: colors.parcel, textAlign: 'center' }}>
            ✓ {v.status === 'paid_card' ? s.paidAmount(money(v.charged_cents ?? 0, locale)) : s.streetHailPaidCash(money(v.cash_collected_cents ?? v.charged_cents ?? 0, locale))}
          </Text>
          {v.status === 'paid_card' && v.tip_cents ? <Text style={{ textAlign: 'center', fontSize: 16 }}>{s.tipIncluded(money(v.tip_cents, locale))}</Text> : null}
          <SendReceipt trip={trip} v={v} api={api} s={s} locale={locale} />
          <Button title={s.done} onPress={onDone} />
        </>
      ) : (
        <>
          <Text style={{ fontSize: 40, fontWeight: '900', color: colors.ink, textAlign: 'center' }}>{money(v.charged_cents ?? 0, locale)}</Text>
          {v.card_available ? (
            <>
              <Text style={{ fontSize: 18, fontWeight: '800', textAlign: 'center' }}>{s.scanToPay}</Text>
              <Qr uri={v.qr_png} label={s.scanToPay} />
              <Text style={{ color: colors.muted, textAlign: 'center' }}>{s.scanToPayHint}</Text>
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
                <ActivityIndicator /><Text style={{ color: colors.muted }}>{s.waitingPayment}</Text>
              </View>
              {v.last_attempt === 'declined' ? <Banner tone="warn" text={s.cardDeclined} /> : null}
            </>
          ) : <Banner tone="info" text={s.cardPayUnavailable} />}
          {cash ? (
            <View style={{ backgroundColor: '#F8FAFC', borderRadius: 12, padding: 12, gap: 8 }}>
              <Field label={s.cashAmount} value={cashText} onChangeText={setCashText} keyboardType="decimal-pad"
                placeholder={v.charged_cents != null ? (v.charged_cents / 100).toFixed(2) : ''} hint={s.cashHint} />
              {cashText && cents == null ? <Banner tone="warn" text={s.cashAmountInvalid} /> : null}
              <Button title={cents != null ? `${s.cashConfirm} · ${money(cents, locale)}` : s.cashConfirm} onPress={() => { void payCash(); }} loading={busy} disabled={cents == null} />
              <Button variant="secondary" title={s.closeLabel} onPress={() => setCash(false)} disabled={busy} />
            </View>
          ) : <Button variant="secondary" title={`💵 ${v.card_available ? s.paidCashInstead : s.cashPaid}`} onPress={() => { setCashText(''); setCash(true); }} />}
        </>
      )}
      {error ? <Banner tone="danger" text={error} /> : null}
    </View>
  );
}

/**
 * The receipt of a paid street hail, typed by the driver as the passenger says it: an email or a mobile
 * number. When the server has no email or SMS service, the phone's own Mail or Messages opens, filled in.
 */
function SendReceipt({ trip, v, api, s, locale }: { trip: LiveTrip; v: StreetHailPayment; api: TransPoClient; s: Strings; locale: Locale }) {
  const [to, setTo] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<string>();
  const [error, setError] = useState<string>();
  const [qr, setQr] = useState(false);
  const contact = to.trim();
  const email = contact.includes('@');
  const digits = contact.replace(/[^\d+]/g, '');
  const valid = email ? /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact) : digits.replace('+', '').length >= 10;

  async function send() {
    setBusy(true); setError(undefined); setSent(undefined);
    try {
      if (email ? v.receipt_channels?.email : v.receipt_channels?.sms) {
        await api.sendStreetHailReceipt(trip.id, contact, locale);
        setSent(s.receiptSent(contact));
      } else {
        const body = encodeURIComponent(s.receiptMessage(`${v.receipt_url ?? v.pay_url}${locale === 'en' ? '?lang=en' : ''}`));
        await Linking.openURL(email ? `mailto:${contact}?subject=${encodeURIComponent(s.receiptSubject)}&body=${body}`
          : `sms:${digits}${Platform.OS === 'ios' ? '&' : '?'}body=${body}`);
        setSent(s.receiptOpened);
      }
      setTo('');
    } catch (e) { setError(errorText(e, locale)); } finally { setBusy(false); }
  }

  return (
    <View style={{ gap: 8 }}>
      <Field label={s.receiptContact} value={to} onChangeText={(x) => { setTo(x); setSent(undefined); }} keyboardType="email-address" autoCapitalize="none" autoCorrect={false} />
      <Button title={s.receiptSend} onPress={() => { Keyboard.dismiss(); void send(); }} loading={busy} disabled={!valid} />
      {sent ? <Banner text={sent} /> : null}
      {error ? <Banner tone="danger" text={error} /> : null}
      <Button variant="secondary" title={qr ? s.receiptHideQr : s.receiptShowQr} onPress={() => setQr(!qr)} />
      {qr ? (
        <>
          <Text style={{ textAlign: 'center', color: colors.muted }}>{s.receiptQr}</Text>
          <Qr uri={v.qr_png} label={s.receiptQr} />
        </>
      ) : null}
    </View>
  );
}

function Qr({ uri, label }: { uri: string; label: string }) {
  return (
    <View style={{ alignItems: 'center' }}>
      <Image source={{ uri }} style={{ width: 260, height: 260, backgroundColor: '#fff' }} accessibilityLabel={label} accessibilityIgnoresInvertColors />
    </View>
  );
}

export type Spot = { lat: number; lng: number; address: string | null };

/**
 * Street hail: the destination and up to a few stops, typed by the driver during the ride (the
 * passenger tells them). Navigation goes there; the meter still sets the fare. Opened from the
 * "Destination" button under the meter.
 */
export function StreetHailRouteEditor({ trip, api, s, locale, onClose }: { trip: LiveTrip; api: TransPoClient; s: Strings; locale: Locale; onClose: () => void }) {
  const hasDest = !!trip.dropoff_address;
  const [dest, setDest] = useState<Spot | null>(hasDest ? { ...trip.dropoff, address: trip.dropoff_address } : null);
  const [stops, setStops] = useState<Spot[]>(trip.stops ?? []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function save() {
    setBusy(true); setError(undefined);
    try {
      await api.setStreetHailRoute(trip.id, { dropoff: dest ? { lat: dest.lat, lng: dest.lng } : null, dropoff_address: dest?.address ?? null, stops });
      onClose();
    } catch (e) { setError(errorText(e, locale)); }
    finally { setBusy(false); }
  }

  return (
    <View style={{ gap: 8, backgroundColor: '#F8FAFC', borderRadius: 12, padding: 10 }}>
      {stops.map((x, i) => (
        <PlaceField key={`stop-${i}`} label={s.stopN(i + 1)} value={x} near={trip.pickup}
          onPick={(p) => setStops((l) => l.map((y, j) => (j === i ? p : y)))} onRemove={() => setStops((l) => l.filter((_, j) => j !== i))} />
      ))}
      <PlaceField label={s.destinationOptional} value={dest} near={trip.pickup} onPick={setDest} onRemove={dest ? () => setDest(null) : undefined} />
      {/* "Add a stop": the address typed becomes a stop on the way, and the next one is the destination. */}
      {stops.length < 3 ? <Button variant="secondary" title={`+ ${s.addStop}`} onPress={() => { if (dest) { setStops((l) => [...l, dest]); setDest(null); } }} disabled={!dest} /> : null}
      {error ? <Banner tone="danger" text={error} /> : null}
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <View style={{ flex: 1 }}><Button variant="secondary" title={s.closeLabel} onPress={onClose} disabled={busy} /></View>
        <View style={{ flex: 1 }}><Button title={s.saveRoute} onPress={() => { void save(); }} loading={busy} /></View>
      </View>
    </View>
  );
}

/** Search-as-you-type address field (the API's map search). */
export function PlaceField({ label, value, near, onPick, onRemove }: { label: string; value: Spot | null; near?: LatLng; onPick: (p: Spot) => void; onRemove?: () => void }) {
  const { geo, s, locale } = useDriver();
  const [text, setText] = useState('');
  const [rows, setRows] = useState<Suggestion[]>([]);
  const [loading, setLoading] = useState(false);
  const seq = useRef(0);
  useEffect(() => {
    if (!text.trim()) { setRows([]); return; }
    const ctl = new AbortController(), n = ++seq.current;
    const t = setTimeout(async () => {
      setLoading(true);
      try { const r = await geo.search(text, { locale, near, signal: ctl.signal }); if (n === seq.current) setRows(r); }
      catch { /* keep the last list */ }
      finally { if (n === seq.current) setLoading(false); }
    }, 250);
    return () => { clearTimeout(t); ctl.abort(); };
  }, [text]); // eslint-disable-line react-hooks/exhaustive-deps

  async function choose(x: Suggestion) {
    setLoading(true);
    try {
      const p: GeoPlace = await geo.resolve(x, { locale });
      seq.current++;
      onPick({ lat: p.lat, lng: p.lng, address: p.label ?? x.label });
      setText(''); setRows([]); Keyboard.dismiss();
    } catch { /* stay */ } finally { setLoading(false); }
  }

  return (
    <View style={{ gap: 4 }}>
      <Text style={{ fontWeight: '700', color: colors.ink }}>{label}</Text>
      <View style={{ flexDirection: 'row', alignItems: 'center', borderWidth: 1.5, borderColor: colors.line, borderRadius: 12, backgroundColor: '#fff', paddingHorizontal: 12 }}>
        <TextInput value={text || value?.address || ''} onChangeText={setText} placeholder={s.searchAddress} placeholderTextColor={colors.muted}
          autoCorrect={false} returnKeyType="search" onSubmitEditing={() => { if (rows[0]) void choose(rows[0]); }} accessibilityLabel={label}
          style={{ flex: 1, paddingVertical: 12, fontSize: 16, color: colors.ink }} />
        {loading ? <ActivityIndicator /> : null}
        {onRemove ? (
          <Pressable onPress={onRemove} accessibilityRole="button" accessibilityLabel={`${s.removeStopLabel}: ${label}`} hitSlop={8} style={{ paddingLeft: 8, paddingVertical: 8 }}>
            <Text style={{ color: colors.danger, fontSize: 18, fontWeight: '700' }}>✕</Text>
          </Pressable>
        ) : null}
      </View>
      {rows.length ? (
        <View style={{ borderWidth: 1, borderColor: colors.line, borderRadius: 12, backgroundColor: '#fff' }}>
          {rows.map((x, i) => (
            <Pressable key={x.id} onPress={() => { void choose(x); }} style={{ padding: 12, borderTopWidth: i ? 1 : 0, borderColor: colors.line }}>
              <Text style={{ fontSize: 15, color: colors.ink }}>{x.label}</Text>
              {x.secondary ? <Text style={{ fontSize: 13, color: colors.muted }}>{x.secondary}</Text> : null}
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  );
}
