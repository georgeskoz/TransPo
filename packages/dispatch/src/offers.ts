import type { OfferChannel, OfferPayload, OfferResult } from './types';

export type WithdrawReason = 'timeout' | 'trip_cancelled' | 'disconnected' | 'taken';

/** What the broker pushes to a driver's device. `expires_at` is epoch milliseconds. */
export interface OfferSink {
  /** Deliver an offer. Return false when the driver has no live connection (counts as a decline). */
  sendOffer(driverId: string, offer: OfferPayload & { expires_at: number; timeout_sec: number }): boolean | Promise<boolean>;
  /** Tell the driver an offer is gone (timed out, the rider cancelled, or another driver took it). */
  withdrawOffer(driverId: string, tripId: string, reason: WithdrawReason): void | Promise<void>;
}

interface Pending { driverId: string; tripId: string; resolve: (r: OfferResult) => void; timer: ReturnType<typeof setTimeout>; offer: OfferPayload & { expires_at: number; timeout_sec: number } }

/**
 * Live OfferChannel: sends the offer over the driver's socket and resolves when the driver
 * answers, the timer runs out, the driver disconnects or the rider cancels.
 * Usually one live offer per trip (offers are sequential); a fleet-wide offer has one per driver.
 */
export class OfferBroker implements OfferChannel {
  /** trip id -> driver id -> live offer. */
  private pending = new Map<string, Map<string, Pending>>();
  private cancelled = new Set<string>();

  constructor(private sink: OfferSink, private now: () => number = Date.now) {}

  private get(tripId: string, driverId: string) { return this.pending.get(tripId)?.get(driverId); }

  /** `concurrent`: part of a fleet-wide offer, so other drivers' live offers for the trip stay. */
  offer(driverId: string, payload: OfferPayload, timeoutSec: number, opts: { concurrent?: boolean } = {}): Promise<OfferResult> {
    const tripId = payload.trip_id;
    if (this.cancelled.has(tripId)) return Promise.resolve('declined');
    // Defensive: never two sequential offers live for one trip (or two for the same driver).
    if (!opts.concurrent) for (const d of [...(this.pending.get(tripId)?.keys() ?? [])]) this.settle(tripId, d, 'timeout');
    else this.settle(tripId, driverId, 'timeout');
    const offer = { ...payload, timeout_sec: timeoutSec, expires_at: this.now() + timeoutSec * 1000 };
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (this.get(tripId, driverId)?.timer !== timer) return;
        this.drop(tripId, driverId);
        void this.sink.withdrawOffer(driverId, tripId, 'timeout');
        resolve('timeout');
      }, timeoutSec * 1000);
      // Pending before sending, so an answer that arrives while delivery is still in flight
      // (another API instance, a fast driver) is not lost.
      if (!this.pending.has(tripId)) this.pending.set(tripId, new Map());
      this.pending.get(tripId)!.set(driverId, { driverId, tripId, resolve, timer, offer });
      const undelivered = () => { if (this.get(tripId, driverId)?.timer === timer) this.settle(tripId, driverId, 'declined'); };
      try {
        const sent = this.sink.sendOffer(driverId, offer);
        if (sent === false) undelivered();
        else if (sent !== true) sent.then((ok) => { if (!ok) undelivered(); }, undelivered);
      } catch { undelivered(); }
    });
  }

  /** Driver's answer. Returns false if there is no live offer for this driver and trip (late or forged). */
  respond(driverId: string, tripId: string, accept: boolean): boolean {
    if (!this.get(tripId, driverId)) return false;
    this.settle(tripId, driverId, accept ? 'accepted' : 'declined');
    return true;
  }

  /** Fleet-wide offer: someone took the ride, take it back from every other driver. */
  withdrawOthers(tripId: string, keepDriverId: string) {
    for (const d of [...(this.pending.get(tripId)?.keys() ?? [])]) {
      if (d === keepDriverId) continue;
      void this.sink.withdrawOffer(d, tripId, 'taken');
      this.settle(tripId, d, 'withdrawn');
    }
  }

  /** The trip is gone: withdraw the live offers and refuse any further offers for it. */
  cancelTrip(tripId: string) {
    this.cancelled.add(tripId);
    for (const d of [...(this.pending.get(tripId)?.keys() ?? [])]) {
      void this.sink.withdrawOffer(d, tripId, 'trip_cancelled');
      this.settle(tripId, d, 'declined');
    }
  }

  /** Dispatch for this trip is over; free the memory used for cancellation tracking. */
  forget(tripId: string) { this.cancelled.delete(tripId); }

  /** Driver's last socket closed: their live offers count as timed out. */
  driverGone(driverId: string) {
    for (const p of this.all()) if (p.driverId === driverId) this.settle(p.tripId, driverId, 'timeout');
  }

  pendingFor(driverId: string): string[] {
    return this.all().filter((p) => p.driverId === driverId).map((p) => p.tripId);
  }

  /** Live offers for a driver, e.g. to re-send when they reopen the app from a push notification. */
  liveOffers(driverId: string): (OfferPayload & { expires_at: number; timeout_sec: number })[] {
    return this.all().filter((p) => p.driverId === driverId && p.offer.expires_at > this.now()).map((p) => p.offer);
  }

  private all(): Pending[] { return [...this.pending.values()].flatMap((m) => [...m.values()]); }

  private drop(tripId: string, driverId: string) {
    const m = this.pending.get(tripId);
    m?.delete(driverId);
    if (m && !m.size) this.pending.delete(tripId);
  }

  private settle(tripId: string, driverId: string, r: OfferResult) {
    const p = this.get(tripId, driverId);
    if (!p) return;
    clearTimeout(p.timer);
    this.drop(tripId, driverId);
    p.resolve(r);
  }
}
