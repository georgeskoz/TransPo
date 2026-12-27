import type pg from 'pg';

/**
 * Push notifications through the Expo push service (one API for APNs and FCM).
 * https://docs.expo.dev/push-notifications/sending-notifications/
 */
export interface PushMessage {
  to: string;
  title: string;
  body: string;
  data?: Record<string, unknown>;
  /** 'default', or a sound file bundled in the app (iOS; Android plays its channel's sound). */
  sound?: string | null;
  priority?: 'default' | 'normal' | 'high';
  /** Android notification channel, created by the app ('offer_ring', 'offers' or 'trips'). */
  channelId?: string;
  /** Seconds the push service keeps trying; offers are worthless after they expire. */
  ttl?: number;
  /** iOS: 'time-sensitive' breaks through Focus modes for offers and "driver is here". */
  interruptionLevel?: 'active' | 'time-sensitive' | 'passive';
  /** iOS/Android: replaces an earlier notification with the same id (one per trip). */
  collapseId?: string;
}

/** New-ride rings bundled in the driver app: <name>.wav on iOS, the channel <name> on Android. */
export const OFFER_SOUNDS = ['offer_ring', 'offer_ring_bells', 'offer_ring_digital', 'offer_ring_melody'] as const;

export type PushTicket =
  | { status: 'ok'; id: string }
  | { status: 'error'; message: string; details?: { error?: string } };

export interface PushSender {
  send(msgs: PushMessage[]): Promise<PushTicket[]>;
  /** Delivery receipts for earlier tickets, by ticket id. Missing ids have no receipt yet. */
  receipts?(ids: string[]): Promise<Record<string, PushTicket | { status: 'ok' }>>;
}

const EXPO_SEND = 'https://exp.host/--/api/v2/push/send';
const EXPO_RECEIPTS = 'https://exp.host/--/api/v2/push/getReceipts';

/** Expo push service. EXPO_ACCESS_TOKEN is needed only when push security is turned on for the project. */
export function expoPushSender(env: NodeJS.ProcessEnv = process.env, fetchImpl: typeof fetch = fetch): PushSender {
  const headers: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json' };
  if (env.EXPO_ACCESS_TOKEN) headers.authorization = `Bearer ${env.EXPO_ACCESS_TOKEN}`;

  async function post(url: string, body: unknown): Promise<any> {
    for (let attempt = 0; ; attempt++) {
      const res = await fetchImpl(url, { method: 'POST', headers, body: JSON.stringify(body) });
      // 429 and 5xx are worth a retry; 400s mean a bad payload or credentials.
      if ((res.status === 429 || res.status >= 500) && attempt < 2) {
        await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
        continue;
      }
      if (!res.ok) throw new Error(`expo push ${res.status}: ${await res.text()}`);
      return res.json();
    }
  }

  return {
    async send(msgs) {
      const out: PushTicket[] = [];
      for (let i = 0; i < msgs.length; i += 100) { // the service takes at most 100 per request
        const chunk = msgs.slice(i, i + 100);
        const body = await post(EXPO_SEND, chunk);
        out.push(...((body.data ?? []) as PushTicket[]));
      }
      return out;
    },
    async receipts(ids) {
      const out: Record<string, PushTicket> = {};
      for (let i = 0; i < ids.length; i += 1000) {
        const body = await post(EXPO_RECEIPTS, { ids: ids.slice(i, i + 1000) });
        Object.assign(out, body.data ?? {});
      }
      return out;
    },
  };
}

/** Development: print notifications instead of sending them. */
export const logPushSender = (log: (msg: string) => void = console.log): PushSender => ({
  async send(msgs) {
    for (const m of msgs) log(`[push] ${m.to.slice(0, 24)}… ${m.title}: ${m.body}`);
    return msgs.map((_, i) => ({ status: 'ok' as const, id: `log-${Date.now()}-${i}` }));
  },
});

/** Tests: keeps every message. */
export class MemoryPushSender implements PushSender {
  sent: PushMessage[] = [];
  /** Tokens that answer DeviceNotRegistered. */
  dead = new Set<string>();
  async send(msgs: PushMessage[]): Promise<PushTicket[]> {
    this.sent.push(...msgs);
    return msgs.map((m, i) => (this.dead.has(m.to)
      ? { status: 'error', message: 'not registered', details: { error: 'DeviceNotRegistered' } }
      : { status: 'ok', id: `mem-${this.sent.length}-${i}` }));
  }
}

/** PUSH_PROVIDER = expo | log | off. Defaults to expo in production and log elsewhere. */
export function pushSenderFromEnv(env: NodeJS.ProcessEnv = process.env, log?: (m: string) => void): PushSender | null {
  const p = env.PUSH_PROVIDER ?? (env.NODE_ENV === 'production' ? 'expo' : 'log');
  if (p === 'off') return null;
  if (p === 'expo') return expoPushSender(env);
  return logPushSender(log);
}

export const isExpoPushToken = (t: string) => /^Expo(nent)?PushToken\[[A-Za-z0-9_\-]+\]$/.test(t);

/**
 * "Your driver is nearby": sent once per trip when the driver comes within this many metres
 * (straight line) of the pickup. Per market in Paramètres (market_settings.rider_alerts.nearby_m).
 */
export const NEARBY_DEFAULT_M = 400;
export const NEARBY_MIN_M = 100;
export const NEARBY_MAX_M = 1500;

// ---------------------------------------------------------------------------- texts
type Lang = 'fr' | 'en';
type Text = { title: string; body: string };
type TripKind = 'taxi' | 'parcel';

/** Notification copy, French first (default locale fr-CA). */
export const PUSH_TEXT = {
  offer: (l: Lang, kind: TripKind, mins: number, place: string | null): Text => (l === 'fr'
    ? { title: kind === 'taxi' ? 'Nouvelle course' : 'Nouvelle livraison', body: `Prise en charge à ${mins} min${place ? ` · ${place}` : ''}. Touchez pour répondre.` }
    : { title: kind === 'taxi' ? 'New ride request' : 'New delivery request', body: `Pickup ${mins} min away${place ? ` · ${place}` : ''}. Tap to respond.` }),
  riderCancelled: (l: Lang, kind: TripKind): Text => (l === 'fr'
    ? { title: kind === 'taxi' ? 'Course annulée' : 'Livraison annulée', body: 'Le client a annulé. Vous êtes de nouveau disponible.' }
    : { title: kind === 'taxi' ? 'Ride cancelled' : 'Delivery cancelled', body: 'The customer cancelled. You are available again.' }),
  driverCancelled: (l: Lang, kind: TripKind): Text => (l === 'fr'
    ? { title: kind === 'taxi' ? 'Course annulée' : 'Livraison annulée', body: kind === 'taxi' ? 'Le chauffeur a annulé la course. Aucuns frais ne vous sont facturés.' : 'Le coursier a annulé la livraison. Aucuns frais ne vous sont facturés.' }
    : { title: kind === 'taxi' ? 'Ride cancelled' : 'Delivery cancelled', body: kind === 'taxi' ? 'The driver cancelled the ride. You are not charged.' : 'The courier cancelled the delivery. You are not charged.' }),
  newDriverSearch: (l: Lang, kind: TripKind): Text => (l === 'fr'
    ? { title: kind === 'taxi' ? 'Votre chauffeur a annulé' : 'Votre coursier a annulé', body: `Nous cherchons un autre ${kind === 'taxi' ? 'chauffeur' : 'coursier'}. Vous n’avez rien à faire.` }
    : { title: kind === 'taxi' ? 'Your driver cancelled' : 'Your courier cancelled', body: 'We are finding you another one. You don’t need to do anything.' }),
  matched: (l: Lang, kind: TripKind, mins: number | null): Text => (l === 'fr'
    ? { title: kind === 'taxi' ? 'Chauffeur en route' : 'Coursier en route', body: mins != null ? `Arrivée dans environ ${mins} min.` : 'Suivez son arrivée en direct.' }
    : { title: kind === 'taxi' ? 'Driver on the way' : 'Courier on the way', body: mins != null ? `Arriving in about ${mins} min.` : 'Follow them live on the map.' }),
  nearby: (l: Lang, kind: TripKind, metres: number = NEARBY_DEFAULT_M): Text => (l === 'fr'
    ? { title: kind === 'taxi' ? 'Votre chauffeur arrive' : 'Votre coursier arrive', body: `${kind === 'taxi' ? 'Il' : 'Le coursier'} est à moins de ${metres} m. ${kind === 'taxi' ? 'Préparez-vous.' : 'Préparez le colis.'}` }
    : { title: kind === 'taxi' ? 'Your driver is almost there' : 'Your courier is almost there', body: `Less than ${metres} m away. ${kind === 'taxi' ? 'Get ready.' : 'Have the parcel ready.'}` }),
  arrived: (l: Lang, kind: TripKind): Text => (l === 'fr'
    ? { title: kind === 'taxi' ? 'Votre chauffeur est arrivé' : 'Votre coursier est arrivé', body: kind === 'taxi' ? 'Il vous attend au point de prise en charge.' : 'Confirmez le contenu dans l’application, puis remettez-lui le colis.' }
    : { title: kind === 'taxi' ? 'Your driver is here' : 'Your courier is here', body: kind === 'taxi' ? 'They are waiting at the pickup point.' : 'Confirm what is inside in the app, then hand over the package.' }),
  pickedUp: (l: Lang): Text => (l === 'fr'
    ? { title: 'Ramassage confirmé', body: 'Le livreur a votre colis. Il est en route vers sa destination.' }
    : { title: 'Pickup confirmed', body: 'The courier has your package. It is on its way.' }),
  completed: (l: Lang, kind: TripKind, brand = 'TransPo'): Text => (l === 'fr'
    ? { title: kind === 'taxi' ? 'Course terminée' : 'Livraison confirmée', body: `Merci d’avoir choisi ${brand}.` }
    : { title: kind === 'taxi' ? 'Trip complete' : 'Drop-off confirmed', body: `Thanks for choosing ${brand}.` }),
  driverLate: (l: Lang, kind: TripKind, mins: number): Text => (l === 'fr'
    ? { title: kind === 'taxi' ? 'Votre chauffeur est en retard' : 'Votre coursier est en retard', body: `En route depuis ${mins} min. Vous pouvez demander un autre ${kind === 'taxi' ? 'chauffeur' : 'coursier'} ou annuler sans frais.` }
    : { title: kind === 'taxi' ? 'Your driver is running late' : 'Your courier is running late', body: `On the way for ${mins} min. You can ask for another ${kind === 'taxi' ? 'driver' : 'courier'} or cancel at no charge.` }),
  scheduledReminder: (l: Lang, when: string): Text => (l === 'fr'
    ? { title: 'Rappel : votre course réservée', body: `Prise en charge ${when}. La recherche d’un chauffeur commence un peu avant.` }
    : { title: 'Reminder: your booked ride', body: `Pickup ${when}. We start finding your driver shortly before.` }),
  scheduledDriver: (l: Lang, when: string, place: string | null): Text => (l === 'fr'
    ? { title: 'Course réservée pour vous', body: `Prise en charge ${when}${place ? ` · ${place}` : ''}.` }
    : { title: 'A booked ride is yours', body: `Pickup ${when}${place ? ` · ${place}` : ''}.` }),
  scheduledHoldFailed: (l: Lang): Text => (l === 'fr'
    ? { title: 'Course réservée annulée', body: 'Votre carte a été refusée au moment de chercher un chauffeur. Réservez de nouveau avec une autre carte.' }
    : { title: 'Booked ride cancelled', body: 'Your card was declined when we started finding your driver. Book again with another card.' }),
  unfulfilled: (l: Lang, kind: TripKind): Text => (l === 'fr'
    ? { title: 'Aucun chauffeur disponible', body: kind === 'taxi' ? 'Aucun taxi n’a accepté. Réessayez dans quelques minutes.' : 'Aucun coursier n’a accepté. Réessayez dans quelques minutes.' }
    : { title: 'No drivers available', body: kind === 'taxi' ? 'No taxi accepted your request. Please try again in a few minutes.' : 'No courier accepted your request. Please try again in a few minutes.' }),
};

// ---------------------------------------------------------------------------- notifier
export interface TripRef { id: string; service_type: TripKind; customer_id: string; driver_id: string | null; pickup_address?: string | null }

/**
 * Who gets which notification. Looks up the user's live devices (tokens whose session is still
 * signed in) and language, sends, and switches off tokens Expo reports as gone.
 * Every method is fire-and-forget safe: failures are logged, never thrown into dispatch.
 */
export class Notifier {
  /** Ticket id -> token, waiting for a delivery receipt. */
  private tickets = new Map<string, string>();
  private reachable = new Map<string, { yes: boolean; at: number }>();

  constructor(private db: pg.Pool, private sender: PushSender, private log: (msg: string, err?: unknown) => void = console.error) {}

  /** Live device tokens and language for a user in one app. */
  async devices(userId: string, role: 'rider' | 'driver'): Promise<{ tokens: string[]; offerSounds: string[]; lang: Lang }> {
    const { rows } = await this.db.query(
      `SELECT p.token, p.offer_sound, u.locale FROM push_tokens p
         JOIN auth_sessions s ON s.id = p.session_id
         JOIN users u ON u.id = p.user_id
        WHERE p.user_id = $1 AND p.app_role = $2 AND p.disabled_at IS NULL
          AND s.revoked_at IS NULL AND s.expires_at > now()`, [userId, role]);
    return { tokens: rows.map((r) => r.token), offerSounds: rows.map((r) => r.offer_sound ?? 'offer_ring'), lang: rows[0]?.locale === 'en-CA' ? 'en' : 'fr' };
  }

  async driverUser(driverId: string): Promise<string | null> {
    return (await this.db.query(`SELECT user_id FROM drivers WHERE id = $1`, [driverId])).rows[0]?.user_id ?? null;
  }

  /** Whether a driver has a device that can receive offers by push (cached for a minute). */
  async refreshReachable(driverId: string): Promise<boolean> {
    const hit = this.reachable.get(driverId);
    if (hit && Date.now() - hit.at < 60_000) return hit.yes;
    const user = await this.driverUser(driverId);
    const yes = !!user && (await this.devices(user, 'driver')).tokens.length > 0;
    this.reachable.set(driverId, { yes, at: Date.now() });
    return yes;
  }

  isReachable(driverId: string) { return this.reachable.get(driverId)?.yes ?? false; }
  forgetReachable(driverId: string) { this.reachable.delete(driverId); }

  async toUser(userId: string, role: 'rider' | 'driver', text: (l: Lang) => Text, extra: Omit<PushMessage, 'to' | 'title' | 'body'>, ring = false): Promise<number> {
    const { tokens, offerSounds, lang } = await this.devices(userId, role);
    if (!tokens.length) return 0;
    const t = text(lang);
    const msgs = tokens.map((to, i) => ({ to, ...t, sound: 'default', ...extra, ...(ring ? { sound: `${offerSounds[i]}.wav`, channelId: offerSounds[i] } : {}) }));
    const tickets = await this.sender.send(msgs);
    await this.handleTickets(msgs.map((m) => m.to), tickets);
    return tokens.length;
  }

  private async handleTickets(tokens: string[], tickets: PushTicket[]) {
    const dead: string[] = [];
    tickets.forEach((tk, i) => {
      if (tk.status === 'ok') { if (this.sender.receipts) this.tickets.set(tk.id, tokens[i]!); }
      else if (tk.details?.error === 'DeviceNotRegistered') dead.push(tokens[i]!);
      else this.log(`push failed: ${tk.message}`);
    });
    if (dead.length) await this.disable(dead);
  }

  async disable(tokens: string[]) {
    await this.db.query(`UPDATE push_tokens SET disabled_at = now() WHERE token = ANY($1)`, [tokens]);
  }

  /** Run every ~15 minutes: switches off tokens whose receipts say DeviceNotRegistered. */
  async checkReceipts() {
    if (!this.sender.receipts || !this.tickets.size) return;
    const ids = [...this.tickets.keys()];
    const receipts = await this.sender.receipts(ids);
    const dead: string[] = [];
    for (const [id, r] of Object.entries(receipts)) {
      const token = this.tickets.get(id);
      this.tickets.delete(id);
      if (r.status === 'error') {
        if ((r as { details?: { error?: string } }).details?.error === 'DeviceNotRegistered' && token) dead.push(token);
        else this.log(`push receipt error: ${(r as { message?: string }).message}`);
      }
    }
    if (dead.length) await this.disable(dead);
  }

  private inflight = new Set<Promise<unknown>>();
  private safe(p: Promise<unknown>) {
    const q = p.catch((e) => this.log('push notification failed', e)).finally(() => this.inflight.delete(q));
    this.inflight.add(q);
  }

  /** Tests: wait for notifications already started. */
  async settle() { while (this.inflight.size) await Promise.all([...this.inflight]); }

  // ------------------------------------------------------------------ events
  /** Driver: a ride or delivery offer while the app is in the background. */
  offer(driverId: string, trip: TripRef, etaSec: number, expiresAt: number) {
    this.safe((async () => {
      const user = await this.driverUser(driverId);
      if (!user) return;
      const ttl = Math.max(1, Math.round((expiresAt - Date.now()) / 1000));
      await this.toUser(user, 'driver', (l) => PUSH_TEXT.offer(l, trip.service_type, Math.max(1, Math.round(etaSec / 60)), trip.pickup_address ?? null), {
        data: { type: 'offer', trip_id: trip.id, expires_at: expiresAt },
        priority: 'high', ttl, interruptionLevel: 'time-sensitive', collapseId: `offer-${trip.id}`,
        // Rings with the tone picked on each device (an app version without that file plays the default sound).
      }, true);
    })());
  }

  /** Rider (and the driver, when the rider cancels): a trip status change. */
  tripStatus(trip: TripRef & { status: string; cancelled_by?: string | null }, opts: { etaSec?: number | null } = {}) {
    this.safe((async () => {
      const k = trip.service_type;
      const data = { type: 'trip', trip_id: trip.id, status: trip.status };
      const rider = (text: (l: Lang) => Text, urgent = false) => this.toUser(trip.customer_id, 'rider', text, {
        data, priority: urgent ? 'high' : 'default', channelId: 'trips', collapseId: `trip-${trip.id}`,
        ...(urgent ? { interruptionLevel: 'time-sensitive' as const } : {}),
      });
      const mins = opts.etaSec != null ? Math.max(1, Math.round(opts.etaSec / 60)) : null;
      switch (trip.status) {
        case 'matched': await rider((l) => PUSH_TEXT.matched(l, k, mins)); break;
        case 'arrived': await rider((l) => PUSH_TEXT.arrived(l, k), true); break;
        case 'picked_up': await rider((l) => PUSH_TEXT.pickedUp(l)); break;
        case 'completed': {
          // Thank the rider with the name they booked under (Pro Taxi in Quebec).
          const brand = (await this.db.query(
            `SELECT m.brand->>'name' AS name FROM trips t JOIN market_settings m ON m.id = t.market_setting_id WHERE t.id = $1`, [trip.id])).rows[0]?.name;
          await rider((l) => PUSH_TEXT.completed(l, k, brand ?? undefined));
          break;
        }
        case 'unfulfilled': await rider((l) => PUSH_TEXT.unfulfilled(l, k)); break;
        case 'cancelled': {
          // The driver cancelled (rider no-show, rider asked, unsafe): tell the rider.
          if (trip.cancelled_by === 'driver') { await this.toUser(trip.customer_id, 'rider', (l) => PUSH_TEXT.driverCancelled(l, k), this.driverCancelPush(trip.id, 'cancelled')); break; }
          // The rider cancelled it themselves; tell the driver who was on the way.
          const user = trip.driver_id ? await this.driverUser(trip.driver_id) : null;
          if (user) await this.toUser(user, 'driver', (l) => PUSH_TEXT.riderCancelled(l, k), { data, priority: 'high', channelId: 'trips', collapseId: `trip-${trip.id}` });
          break;
        }
        default: break; // in_progress: the rider is in the car
      }
    })());
  }

  /** The driver dropped the trip and dispatch is looking for another one: tell the rider. */
  driverDropped(trip: TripRef) {
    this.safe(this.toUser(trip.customer_id, 'rider', (l) => PUSH_TEXT.newDriverSearch(l, trip.service_type), this.driverCancelPush(trip.id, 'requested')));
  }

  /**
   * The driver cancelled. `driver_cancelled` makes the rider app show it even while open. Its own collapse
   * id: the next update ("no drivers available", "driver on the way") must not replace it.
   */
  private driverCancelPush(tripId: string, status: 'cancelled' | 'requested'): Omit<PushMessage, 'to' | 'title' | 'body'> {
    return {
      data: { type: 'trip', trip_id: tripId, status, driver_cancelled: true },
      priority: 'high', channelId: 'trips', collapseId: `trip-cancel-${tripId}`, interruptionLevel: 'time-sensitive',
    };
  }

  /** Booked ride: reminder to the rider, the driver staff picked ahead of time, or a declined card at dispatch time. */
  scheduled(kind: 'reminder' | 'driver' | 'hold_failed', trip: TripRef, at: Date) {
    const when = (l: Lang) => at.toLocaleString(l === 'fr' ? 'fr-CA' : 'en-CA', { timeZone: 'America/Toronto', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    const data = { type: 'trip', trip_id: trip.id, status: 'requested', scheduled: true };
    this.safe((async () => {
      if (kind === 'driver') {
        const user = trip.driver_id ? await this.driverUser(trip.driver_id) : null;
        if (user) await this.toUser(user, 'driver', (l) => PUSH_TEXT.scheduledDriver(l, when(l), trip.pickup_address ?? null), { data, priority: 'high', channelId: 'trips' });
        return;
      }
      await this.toUser(trip.customer_id, 'rider', (l) => (kind === 'reminder' ? PUSH_TEXT.scheduledReminder(l, when(l)) : PUSH_TEXT.scheduledHoldFailed(l)),
        { data, priority: 'high', channelId: 'trips', collapseId: `trip-${trip.id}` });
    })());
  }

  /** Rider: the driver is late getting to the pickup (once per delay level). */
  driverLate(trip: TripRef, mins: number) {
    this.safe(this.toUser(trip.customer_id, 'rider', (l) => PUSH_TEXT.driverLate(l, trip.service_type, mins), {
      data: { type: 'trip', trip_id: trip.id, status: 'matched', late: true },
      priority: 'high', channelId: 'trips', collapseId: `trip-${trip.id}`, interruptionLevel: 'time-sensitive',
    }));
  }

  /** Rider: the driver is within `metres` of the pickup (sent once per trip). */
  driverNearby(trip: TripRef, metres: number = NEARBY_DEFAULT_M) {
    this.safe(this.toUser(trip.customer_id, 'rider', (l) => PUSH_TEXT.nearby(l, trip.service_type, metres), {
      data: { type: 'trip', trip_id: trip.id, status: 'matched', nearby: true },
      priority: 'high', channelId: 'trips', collapseId: `trip-${trip.id}`, interruptionLevel: 'time-sensitive',
    }));
  }
}
