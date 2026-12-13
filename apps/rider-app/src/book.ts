import { ApiError, UserMessage, type Strings, type TransPoClient, type Trip, type TripRequest } from '@transpo/client';
import { authenticatePayment } from './card-form';

/**
 * Books a trip and handles the card hold: if the bank asks for 3-D Secure, runs it and confirms,
 * so dispatch starts. Throws an Error with a message for the rider.
 */
export async function bookTrip(api: TransPoClient, s: Strings, req: TripRequest): Promise<Trip> {
  let trip: Trip;
  try {
    trip = await api.createTrip(req);
  } catch (e) {
    if (e instanceof ApiError && e.code === 'no_payment_method') throw new UserMessage(e.body?.stripe_account === 'parcel' ? s.needCardParcel : s.needCard);
    if (e instanceof ApiError && e.code === 'payment_declined') throw new UserMessage(s.paymentDeclined);
    throw e;
  }
  if (trip.payment?.status === 'requires_action' && trip.payment.client_secret) {
    // The key of the Stripe account holding the payment (deliveries may use a separate account).
    const key = trip.payment.publishable_key ?? (await api.payments.config()).publishable_key;
    const ok = await authenticatePayment(trip.payment.client_secret, key);
    if (!ok) throw new UserMessage(s.paymentAuthFailed);
    try {
      trip = { ...trip, payment: await api.payments.confirmTrip(trip.id) };
    } catch (e) {
      if (e instanceof ApiError && e.code === 'payment_declined') throw new UserMessage(s.paymentDeclined);
      throw e;
    }
  }
  return trip;
}
