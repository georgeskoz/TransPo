import type { OfferChannel, OfferPayload, OfferResult } from './types';

/** What the broker pushes to a driver's device. `expires_at` is epoch milliseconds. */
export interface OfferSink {
  /** Deliver an offer. Return false when the driver has no live connection (counts as a decline). */
  sendOffer(driverId: string, offer: OfferPayload & { expires_at: number; timeout_sec: number }): boolean | Promise<boolean>;
  /** Tell the driver an offer is gone (timed out, or the rider cancelled). */
  withdrawOffer(driverId: string, tripId: string, reason: 'timeout' | 'trip_cancelled' | 'disconnected'): void | Promise<void>;
}

interface Pending { driverId: string; tripId: string; resolve: (r: OfferResult) => void; timer: ReturnType<typeof setTimeout>; offer: OfferPayload & { expires_at: number; timeout_sec: number } }

/**
 * Live OfferChannel: sends the offer over the driver's socket and resolves when the driver
 * answers, the timer runs out, the driver disconnects or the rider cancels.
 * One pending offer per trip at a time (offers are sequential), so it is keyed by trip.
 */
export class OfferBroker implements OfferChannel {
  private pending = new Map<string, Pending>();
  private cancelled = new Set<string>();

  constructor(private sink: OfferSink, private now: () => number = Date.now) {}

  offer(driverId: string, payload: OfferPayload, timeoutSec: number): Promise<OfferResult> {
    if (this.cancelled.has(payload.trip_id)) return Promise.resolve('declined');
    this.settle(payload.trip_id, 'timeout'); // defensive: never two live offers for one trip
    const offer = { ...payload, timeout_sec: timeoutSec, expires_at: this.now() + timeoutSec * 1000 };
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (this.pending.get(payload.trip_id)?.timer !== timer) return;
        this.pending.delete(payload.trip_id);
        void this.sink.withdrawOffer(driverId, payload.trip_id, 'timeout');
        resolve('timeout');
      }, timeoutSec * 1000);
      // Pending before sending, so an answer that arrives while delivery is still in flight
      // (another API instance, a fast driver) is not lost.
      this.pending.set(payload.trip_id, { driverId, tripId: payload.trip_id, resolve, timer, offer });
      const undelivered = () => { if (this.pending.get(payload.trip_id)?.timer === timer) this.settle(payload.trip_id, 'declined'); };
      try {
        const sent = this.sink.sendOffer(driverId, offer);
        if (sent === false) undelivered();
        else if (sent !== true) sent.then((ok) => { if (!ok) undelivered(); }, undelivered);
      } catch { undelivered(); }
    });
  }

  /** Driver's answer. Returns false if there is no live offer for this driver and trip (late or forged). */
  respond(driverId: string, tripId: string, accept: boolean): boolean {
    const p = this.pending.get(tripId);
    if (!p || p.driverId !== driverId) return false;
    this.settle(tripId, accept ? 'accepted' : 'declined');
    return true;
  }

  /** The trip is gone: withdraw the live offer and refuse any further offers for it. */
  cancelTrip(tripId: string) {
    this.cancelled.add(tripId);
    const p = this.pending.get(tripId);
    if (p) {
      void this.sink.withdrawOffer(p.driverId, tripId, 'trip_cancelled');
      this.settle(tripId, 'declined');
    }
  }

  /** Dispatch for this trip is over; free the memory used for cancellation tracking. */
  forget(tripId: string) { this.cancelled.delete(tripId); }

  /** Driver's last socket closed: their live offer counts as timed out. */
  driverGone(driverId: string) {
    for (const p of [...this.pending.values()]) if (p.driverId === driverId) this.settle(p.tripId, 'timeout');
  }

  pendingFor(driverId: string): string[] {
    return [...this.pending.values()].filter((p) => p.driverId === driverId).map((p) => p.tripId);
  }

  /** Live offers for a driver, e.g. to re-send when they reopen the app from a push notification. */
  liveOffers(driverId: string): (OfferPayload & { expires_at: number; timeout_sec: number })[] {
    return [...this.pending.values()].filter((p) => p.driverId === driverId && p.offer.expires_at > this.now()).map((p) => p.offer);
  }

  private settle(tripId: string, r: OfferResult) {
    const p = this.pending.get(tripId);
    if (!p) return;
    clearTimeout(p.timer);
    this.pending.delete(tripId);
    p.resolve(r);
  }
}
