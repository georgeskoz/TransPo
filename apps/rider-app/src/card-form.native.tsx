import { handleNextAction, initPaymentSheet, initStripe, presentPaymentSheet } from '@stripe/stripe-react-native';
import type { CardSetup } from '@transpo/client';

const RETURN_URL = 'transpo://stripe-redirect';
let initialised: string | null = null;

async function ensureStripe(publishableKey: string) {
  if (initialised === publishableKey) return;
  await initStripe({ publishableKey, merchantIdentifier: 'merchant.ca.transpo', urlScheme: 'transpo' });
  initialised = publishableKey;
}

/**
 * Opens Stripe's card sheet to save a card for later rides. Card numbers go straight from the
 * phone to Stripe; TransPo's servers only ever see the card's brand and last 4 digits.
 * Returns 'saved', 'cancelled' or an error message.
 */
export async function addCardWithSheet(setup: CardSetup, merchantName: string): Promise<'saved' | 'cancelled' | { error: string }> {
  if (!setup.publishable_key) return { error: 'STRIPE_PUBLISHABLE_KEY is not set on the API.' };
  await ensureStripe(setup.publishable_key);
  const init = await initPaymentSheet({
    merchantDisplayName: merchantName,
    customerId: setup.customer_id,
    ...(setup.customer_session_client_secret ? { customerSessionClientSecret: setup.customer_session_client_secret } : {}),
    setupIntentClientSecret: setup.setup_intent_client_secret,
    returnURL: RETURN_URL,
    defaultBillingDetails: { address: { country: 'CA' } },
  } as Parameters<typeof initPaymentSheet>[0]);
  if (init.error) return { error: init.error.message };
  const r = await presentPaymentSheet();
  if (r.error) return r.error.code === 'Canceled' ? 'cancelled' : { error: r.error.message };
  return 'saved';
}

/** Runs 3-D Secure for a booking hold. Returns true when the bank approved it. */
export async function authenticatePayment(clientSecret: string, publishableKey: string | null): Promise<boolean> {
  if (!publishableKey) return false;
  await ensureStripe(publishableKey);
  const r = await handleNextAction(clientSecret, RETURN_URL);
  return !r.error;
}

export const nativeCardForm = true;
