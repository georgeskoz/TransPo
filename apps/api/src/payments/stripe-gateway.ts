import Stripe from 'stripe';
import { GatewayError, type BalanceTxn, type CardSummary, type CheckoutSession, type GatewayEvent, type IntentResult, type IntentStatus, type PaymentGateway, type PayoutAccountStatus, type PayoutDestination } from './gateway';

/**
 * Stripe implementation. Keys come from the environment (STRIPE_SECRET_KEY, STRIPE_PUBLISHABLE_KEY,
 * STRIPE_WEBHOOK_SECRET). Use sk_test_/pk_test_ keys until launch; nothing here changes for live.
 */
export class StripeGateway implements PaymentGateway {
  readonly name = 'stripe' as const;
  private stripe: Stripe;

  /** webhookSecret: one or more signing secrets, comma-separated. Stripe gives each webhook destination its own:
   *  one for "Your account" events (payments, refunds) and one for "Connected accounts" events
   *  (account.updated, the drivers' payout accounts). An event is accepted if any of them verifies it. */
  constructor(private cfg: { secretKey: string; publishableKey: string | null; webhookSecret: string | null }) {
    this.stripe = new Stripe(cfg.secretKey, { maxNetworkRetries: 2, appInfo: { name: 'TransPo' } });
  }

  get publishableKey() { return this.cfg.publishableKey; }

  async createCustomer(input: { user_id: string; email?: string | null; phone?: string | null; name?: string | null }) {
    const c = await this.stripe.customers.create(
      { email: input.email ?? undefined, phone: input.phone ?? undefined, name: input.name ?? undefined, metadata: { user_id: input.user_id } },
      { idempotencyKey: `customer:${input.user_id}` },
    );
    return c.id;
  }

  async startCardSetup(customerId: string) {
    const [si, cs] = await Promise.all([
      this.stripe.setupIntents.create({ customer: customerId, usage: 'off_session', allowed_payment_method_types: ['card'] }),
      this.stripe.customerSessions.create({
        customer: customerId,
        components: {
          mobile_payment_element: {
            enabled: true,
            features: { payment_method_save: 'enabled', payment_method_remove: 'enabled', payment_method_redisplay: 'enabled' },
          },
        },
      }),
    ]);
    return { setup_intent_client_secret: si.client_secret!, customer_session_client_secret: cs.client_secret };
  }

  async listCards(customerId: string): Promise<CardSummary[]> {
    const list = await this.stripe.customers.listPaymentMethods(customerId, { type: 'card', limit: 20 });
    return list.data.map((pm) => ({
      id: pm.id, brand: pm.card?.brand ?? 'card', last4: pm.card?.last4 ?? '', exp_month: pm.card?.exp_month ?? 0, exp_year: pm.card?.exp_year ?? 0,
      wallet: pm.card?.wallet?.type === 'apple_pay' ? 'apple_pay' as const : pm.card?.wallet?.type === 'google_pay' ? 'google_pay' as const : null,
    }));
  }

  async removeCard(customerId: string, paymentMethodId: string) {
    const pm = await this.stripe.paymentMethods.retrieve(paymentMethodId);
    const owner = typeof pm.customer === 'string' ? pm.customer : pm.customer?.id;
    if (owner !== customerId) throw new GatewayError('Card not found', 'card_not_found', 404);
    await this.stripe.paymentMethods.detach(paymentMethodId);
  }

  async deleteCustomer(customerId: string) {
    try {
      await this.stripe.customers.del(customerId);
    } catch (e) {
      if ((e as { code?: string }).code === 'resource_missing') return; // already gone
      throw e;
    }
  }

  async authorize(input: Parameters<PaymentGateway['authorize']>[0]): Promise<IntentResult> {
    try {
      const pi = await this.stripe.paymentIntents.create(
        {
          amount: input.amount_cents,
          currency: 'cad',
          customer: input.customer_id,
          payment_method: input.payment_method_id,
          allowed_payment_method_types: ['card'],
          capture_method: input.capture ? 'automatic' : 'manual',
          confirm: true,
          off_session: input.off_session,
          description: input.description,
          metadata: input.metadata,
          transfer_group: input.metadata.trip_id ? `trip_${input.metadata.trip_id}` : undefined,
        },
        { idempotencyKey: input.idempotency_key },
      );
      return toIntent(pi);
    } catch (e) {
      // Declines come back as errors that still carry the PaymentIntent.
      if (e instanceof Stripe.errors.StripeCardError && e.payment_intent) {
        return { ...toIntent(e.payment_intent), status: 'failed', failure_code: e.decline_code ?? e.code ?? 'card_declined' };
      }
      if (e instanceof Stripe.errors.StripeCardError) throw new GatewayError(e.message, e.decline_code ?? e.code ?? 'card_declined');
      throw e;
    }
  }

  async getIntent(id: string) { return toIntent(await this.stripe.paymentIntents.retrieve(id)); }

  async capture(id: string, amount_cents: number, idempotency_key: string) {
    return toIntent(await this.stripe.paymentIntents.capture(id, { amount_to_capture: amount_cents }, { idempotencyKey: idempotency_key }));
  }

  async cancel(id: string, idempotency_key: string) {
    return toIntent(await this.stripe.paymentIntents.cancel(id, {}, { idempotencyKey: idempotency_key }));
  }

  async refund(input: Parameters<PaymentGateway['refund']>[0]) {
    const r = await this.stripe.refunds.create(
      { payment_intent: input.payment_intent_id, amount: input.amount_cents, metadata: { ...input.metadata, reason: input.reason.slice(0, 450) } },
      { idempotencyKey: input.idempotency_key },
    );
    return { id: r.id, status: refundStatus(r.status) };
  }

  async createPayoutAccount(input: { driver_id: string; email?: string | null; phone?: string | null }) {
    // Accounts v1 with controller properties (Stripe's current recommendation over "type: express"):
    // Express Dashboard, Stripe collects KYC, the platform pays Stripe fees and owns losses.
    const a = await this.stripe.accounts.create(
      {
        country: 'CA',
        email: input.email ?? undefined,
        business_type: 'individual',
        controller: {
          stripe_dashboard: { type: 'express' },
          fees: { payer: 'application' },
          losses: { payments: 'application' },
          requirement_collection: 'stripe',
        },
        capabilities: { transfers: { requested: true } },
        business_profile: { mcc: '4121', product_description: 'Taxi rides and parcel delivery through TransPo' },
        metadata: { driver_id: input.driver_id },
      },
      { idempotencyKey: `payout-account:${input.driver_id}` },
    );
    return toAccount(a);
  }

  async getPayoutAccount(id: string) { return toAccount(await this.stripe.accounts.retrieve(id)); }

  async onboardingLink(accountId: string, urls: { refresh_url: string; return_url: string }) {
    const link = await this.stripe.accountLinks.create({ account: accountId, type: 'account_onboarding', ...urls });
    return link.url;
  }

  async dashboardLink(accountId: string) {
    return (await this.stripe.accounts.createLoginLink(accountId)).url;
  }

  async transfer(input: Parameters<PaymentGateway['transfer']>[0]) {
    const t = await this.stripe.transfers.create(
      {
        amount: input.amount_cents, currency: 'cad', destination: input.account_id,
        source_transaction: input.source_charge_id ?? undefined, transfer_group: input.transfer_group, metadata: input.metadata,
      },
      { idempotencyKey: input.idempotency_key },
    );
    return { id: t.id };
  }

  async reverseTransfer(input: { transfer_id: string; amount_cents: number; idempotency_key: string }) {
    await this.stripe.transfers.createReversal(input.transfer_id, { amount: input.amount_cents }, { idempotencyKey: input.idempotency_key });
  }

  async listBalanceTransactions(from: Date, to: Date): Promise<BalanceTxn[]> {
    const list = await this.stripe.balanceTransactions
      .list({ created: { gte: Math.floor(from.getTime() / 1000), lt: Math.floor(to.getTime() / 1000) }, limit: 100, expand: ['data.source'] })
      .autoPagingToArray({ limit: 20_000 });
    return list.map((t) => {
      const src = t.source as unknown as string | { id: string; object?: string; transfer?: string | { id: string } } | null;
      let source_id: string | null = typeof src === 'string' ? src : src?.id ?? null;
      // A transfer reversal points at the transfer it reverses.
      if (src && typeof src === 'object' && src.object === 'transfer_reversal' && src.transfer) source_id = typeof src.transfer === 'string' ? src.transfer : src.transfer.id;
      return { id: t.id, type: t.type, source_id, amount_cents: t.amount, fee_cents: t.fee, net_cents: t.net, created: new Date(t.created * 1000).toISOString() };
    });
  }

  async describeAccount() {
    const a = await this.stripe.accounts.retrieveCurrent();
    return {
      id: a.id,
      name: a.business_profile?.name ?? a.settings?.dashboard?.display_name ?? null,
      email: a.email ?? null,
      livemode: this.cfg.secretKey.startsWith('sk_live_') || this.cfg.secretKey.startsWith('rk_live_'),
    };
  }

  async createCheckout(input: Parameters<NonNullable<PaymentGateway['createCheckout']>>[0]): Promise<CheckoutSession> {
    // No payment_method_types: Checkout offers what the account has turned on (cards, Apple Pay, Google Pay).
    const s = await this.stripe.checkout.sessions.create({
      mode: 'payment',
      locale: input.locale === 'en' ? 'en' : 'fr-CA',
      line_items: input.lines.filter((l) => l.amount_cents > 0).map((l) => ({
        quantity: 1, price_data: { currency: 'cad', unit_amount: l.amount_cents, product_data: { name: l.name } },
      })),
      payment_intent_data: { capture_method: 'automatic', description: input.description, metadata: input.metadata },
      metadata: input.metadata,
      success_url: input.success_url,
      cancel_url: input.cancel_url,
      // Open for 35 minutes (Stripe allows 30 at the least): long enough to pay in the car.
      expires_at: Math.floor(Date.now() / 1000) + 35 * 60,
    }, { idempotencyKey: input.idempotency_key });
    return toCheckout(s);
  }

  async getCheckout(id: string): Promise<CheckoutSession> {
    return toCheckout(await this.stripe.checkout.sessions.retrieve(id));
  }

  async expireCheckout(id: string) {
    try { await this.stripe.checkout.sessions.expire(id); } catch { /* already paid or expired */ }
  }

  parseWebhook(rawBody: Buffer, signature: string | undefined): GatewayEvent {
    if (!this.cfg.webhookSecret) throw new GatewayError('STRIPE_WEBHOOK_SECRET is not set', 'webhook_not_configured', 500);
    let ev: Stripe.Event | null = null;
    for (const secret of this.cfg.webhookSecret.split(',').map((x) => x.trim()).filter(Boolean)) {
      try {
        ev = this.stripe.webhooks.constructEvent(rawBody, signature ?? '', secret);
        break;
      } catch { /* try the next destination's secret */ }
    }
    if (!ev) throw new GatewayError('Bad webhook signature', 'bad_signature', 400);
    const obj = ev.data.object as unknown;
    switch (ev.type) {
      case 'payment_intent.amount_capturable_updated':
      case 'payment_intent.succeeded':
      case 'payment_intent.payment_failed':
      case 'payment_intent.canceled':
        return { id: ev.id, type: 'intent.updated', intent: toIntent(obj as Stripe.PaymentIntent) };
      case 'account.updated':
        return { id: ev.id, type: 'account.updated', account: toAccount(obj as Stripe.Account) };
      case 'refund.updated':
      case 'refund.failed': {
        const r = obj as Stripe.Refund;
        return { id: ev.id, type: 'refund.updated', refund_id: r.id, status: refundStatus(r.status) };
      }
      case 'charge.dispute.created': {
        const d = obj as Stripe.Dispute;
        const pi = typeof d.payment_intent === 'string' ? d.payment_intent : d.payment_intent?.id ?? null;
        return { id: ev.id, type: 'dispute.created', payment_intent_id: pi, charge_id: typeof d.charge === 'string' ? d.charge : d.charge.id };
      }
      default:
        return { id: ev.id, type: 'ignored', raw_type: ev.type };
    }
  }
}

function intentStatus(pi: Stripe.PaymentIntent): IntentStatus {
  switch (pi.status) {
    case 'requires_capture': return 'authorized';
    case 'succeeded': return 'captured';
    case 'canceled': return 'cancelled';
    case 'requires_payment_method': return 'failed'; // declined; a new card is needed
    default: return 'requires_action'; // requires_action / requires_confirmation / processing
  }
}

function toIntent(pi: Stripe.PaymentIntent): IntentResult {
  const charge = typeof pi.latest_charge === 'string' ? pi.latest_charge : pi.latest_charge?.id ?? null;
  return {
    id: pi.id,
    status: intentStatus(pi),
    amount_cents: pi.amount,
    captured_cents: pi.status === 'succeeded' ? pi.amount_received : 0,
    charge_id: charge,
    client_secret: pi.client_secret,
    failure_code: pi.last_payment_error?.decline_code ?? pi.last_payment_error?.code ?? null,
    metadata: pi.metadata ?? {},
  };
}

function toCheckout(s: Stripe.Checkout.Session): CheckoutSession {
  return {
    id: s.id, url: s.url ?? null, status: (s.status ?? 'open') as CheckoutSession['status'],
    payment_intent_id: typeof s.payment_intent === 'string' ? s.payment_intent : s.payment_intent?.id ?? null,
  };
}

function toAccount(a: Stripe.Account): PayoutAccountStatus {
  return {
    id: a.id,
    details_submitted: a.details_submitted ?? false,
    payouts_enabled: a.payouts_enabled ?? false,
    transfers_active: a.capabilities?.transfers === 'active',
    requirements_due: [...(a.requirements?.currently_due ?? []), ...(a.requirements?.past_due ?? [])],
    destination: toDestination(a),
  };
}

/** The bank account or debit card Stripe pays out to: the default one for CAD, else the first. */
function toDestination(a: Stripe.Account): PayoutDestination | null | undefined {
  const list = a.external_accounts?.data;
  if (!list) return undefined;
  const x = list.find((e) => e.default_for_currency && e.currency === 'cad') ?? list.find((e) => e.default_for_currency) ?? list[0];
  if (!x) return null;
  return x.object === 'card'
    ? { kind: 'card', name: x.brand ?? null, last4: x.last4 }
    : { kind: 'bank_account', name: x.bank_name ?? null, last4: x.last4 };
}

function refundStatus(s: string | null): 'succeeded' | 'pending' | 'failed' {
  return s === 'succeeded' ? 'succeeded' : s === 'failed' || s === 'canceled' ? 'failed' : 'pending';
}
