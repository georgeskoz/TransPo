/**
 * The payment provider behind TransPo. Stripe in staging/production; an in-memory fake for tests
 * and for running the apps locally without a Stripe account. The rest of the API only talks to
 * this interface, never to the Stripe SDK directly.
 */

/**
 * Which Stripe account a payment, a rider's saved cards or a driver's payout account belong to.
 * 'taxi' is the main account (STRIPE_SECRET_KEY...). 'parcel' is the separate deliveries account
 * (STRIPE_PARCEL_SECRET_KEY...); without it, deliveries use the main account too.
 */
export type StripeAccountKey = 'taxi' | 'parcel';
export const STRIPE_ACCOUNT_KEYS: readonly StripeAccountKey[] = ['taxi', 'parcel'];

export type IntentStatus = 'requires_action' | 'authorized' | 'captured' | 'cancelled' | 'failed';

export interface IntentResult {
  id: string;
  status: IntentStatus;
  amount_cents: number;
  /** Amount actually captured (0 until captured). */
  captured_cents: number;
  charge_id: string | null;
  /** Given to the app to finish 3-D Secure when status is requires_action. */
  client_secret: string | null;
  failure_code: string | null;
  /** What TransPo put on the payment (trip_id, payment_id, kind): finds the payment of a Checkout session. */
  metadata?: Record<string, string>;
}

/** A Stripe-hosted payment page (Checkout): card, Apple Pay, Google Pay, for a passenger with no account. */
export interface CheckoutSession {
  id: string;
  url: string | null;
  status: 'open' | 'complete' | 'expired';
  payment_intent_id: string | null;
}

export interface CardSummary {
  id: string;
  brand: string;
  last4: string;
  exp_month: number;
  exp_year: number;
  /** Added with Apple Pay or Google Pay instead of typed in. */
  wallet?: 'apple_pay' | 'google_pay' | null;
}

export interface PayoutAccountStatus {
  id: string;
  details_submitted: boolean;
  payouts_enabled: boolean;
  /** Our transfers can land in the account. */
  transfers_active: boolean;
  requirements_due: string[];
  /** Where Stripe sends the driver's payouts (default CAD bank account or debit card); undefined = not read. */
  destination?: PayoutDestination | null;
}

/** A driver's payout bank account or debit card, as much as we may show (never the full number). */
export interface PayoutDestination {
  kind: 'bank_account' | 'card';
  /** Bank name, or card brand ("Visa", "Mastercard"). */
  name: string | null;
  last4: string;
}

/** Webhook event, reduced to the fields TransPo acts on. */
export type GatewayEvent =
  | { id: string; type: 'intent.updated'; intent: IntentResult }
  | { id: string; type: 'account.updated'; account: PayoutAccountStatus }
  | { id: string; type: 'refund.updated'; refund_id: string; status: 'succeeded' | 'failed' | 'pending' }
  | { id: string; type: 'dispute.created'; payment_intent_id: string | null; charge_id: string }
  | { id: string; type: 'ignored'; raw_type: string };

/** A movement on the platform's Stripe balance (see StripeTxn in @transpo/pricing). */
export interface BalanceTxn {
  id: string; type: string;
  /** The charge / refund / transfer / payout id; for a transfer reversal, the transfer reversed. */
  source_id: string | null;
  amount_cents: number; fee_cents: number; net_cents: number;
  /** ISO time. */
  created: string;
}

export class GatewayError extends Error {
  constructor(message: string, readonly code: string, readonly status = 402) { super(message); }
}

export interface PaymentGateway {
  readonly name: 'stripe' | 'fake';
  /** Public key the apps use to open the card form (null for the fake). */
  readonly publishableKey: string | null;

  createCustomer(input: { user_id: string; email?: string | null; phone?: string | null; name?: string | null }): Promise<string>;
  /**
   * Everything the app's card form needs to save a card for later off-session charges
   * (Stripe: a SetupIntent plus a CustomerSession for PaymentSheet).
   */
  startCardSetup(customerId: string): Promise<{ setup_intent_client_secret: string; customer_session_client_secret: string | null }>;
  listCards(customerId: string): Promise<CardSummary[]>;
  removeCard(customerId: string, paymentMethodId: string): Promise<void>;
  /** Account deletion: deletes the customer and its saved cards. Past charges stay at the provider. */
  deleteCustomer(customerId: string): Promise<void>;

  /** Places a hold (manual capture) on a saved card. */
  authorize(input: {
    customer_id: string; payment_method_id: string; amount_cents: number; description: string;
    metadata: Record<string, string>; idempotency_key: string;
    /** false when the rider is in the app and can complete 3-D Secure. */
    off_session: boolean;
    /** Capture immediately (tips) instead of holding. */
    capture?: boolean;
  }): Promise<IntentResult>;
  getIntent(id: string): Promise<IntentResult>;
  /** Captures up to the authorised amount; the rest of the hold is released. */
  capture(id: string, amount_cents: number, idempotency_key: string): Promise<IntentResult>;
  cancel(id: string, idempotency_key: string): Promise<IntentResult>;
  refund(input: { payment_intent_id: string; amount_cents: number; reason: string; metadata: Record<string, string>; idempotency_key: string }): Promise<{ id: string; status: 'succeeded' | 'pending' | 'failed' }>;

  createPayoutAccount(input: { driver_id: string; email?: string | null; phone?: string | null }): Promise<PayoutAccountStatus>;
  getPayoutAccount(id: string): Promise<PayoutAccountStatus>;
  /** One-time link to Stripe-hosted onboarding (bank account, identity, tax info). */
  onboardingLink(accountId: string, urls: { refresh_url: string; return_url: string }): Promise<string>;
  /** One-time link to the driver's Express Dashboard (payout history, bank details). */
  dashboardLink(accountId: string): Promise<string>;
  transfer(input: { account_id: string; amount_cents: number; source_charge_id: string | null; transfer_group: string; metadata: Record<string, string>; idempotency_key: string }): Promise<{ id: string }>;
  reverseTransfer(input: { transfer_id: string; amount_cents: number; idempotency_key: string }): Promise<void>;

  /**
   * Balance transactions (charges, refunds, transfers, reversals, bank payouts, fees, disputes) created
   * in [from, to), for reconciliation in the accounting pages. Optional: null when the provider can't list them.
   */
  listBalanceTransactions?(from: Date, to: Date): Promise<BalanceTxn[]>;

  /** Which Stripe account the key opens (shown in admin Paramètres so staff can see which is which). */
  describeAccount?(): Promise<{ id: string; name: string | null; email: string | null; livemode: boolean }>;

  /**
   * Street hails: a one-off payment page for the amount (fare + the tip picked on TransPo's pay page),
   * charged at once. Optional: null support means only cash for street hails.
   */
  createCheckout?(input: {
    amount_cents: number; lines: { name: string; amount_cents: number }[]; description: string;
    metadata: Record<string, string>; success_url: string; cancel_url: string; locale: 'fr' | 'en'; idempotency_key: string;
  }): Promise<CheckoutSession>;
  getCheckout?(id: string): Promise<CheckoutSession>;
  /** Closes an unpaid page (the passenger chose another tip, or paid cash). */
  expireCheckout?(id: string): Promise<void>;

  /** Verifies a webhook's signature and decodes it. Throws GatewayError('bad_signature') if forged. */
  parseWebhook(rawBody: Buffer, signature: string | undefined): GatewayEvent;
}
