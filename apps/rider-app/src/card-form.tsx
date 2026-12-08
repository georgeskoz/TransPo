import type { CardSetup } from '@transpo/client';

// Web build: Stripe's native card sheet is not available in the browser. Riders add cards in the
// mobile app (a Stripe.js Payment Element for the web build can be added later).
export async function addCardWithSheet(_setup: CardSetup, _merchantName: string): Promise<'saved' | 'cancelled' | { error: string }> {
  return { error: 'web' };
}

export async function authenticatePayment(_clientSecret: string, _publishableKey: string | null): Promise<boolean> {
  return false;
}

export const nativeCardForm = false;
