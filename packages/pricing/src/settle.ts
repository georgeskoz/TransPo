import { roundCents, taxOnTop } from './quote';
import type { Quote, ServiceType, TariffProfile, TaxRules } from './types';

/** Condition key of the out-of-city dispatch charge on a metered taxi ride. */
export const OUT_OF_CITY_CONDITION = 'out_of_city_dispatch';

/**
 * The tariff and conditions a metered taxi ride is priced with once an out-of-city dispatch charge
 * was set at matching: one more surcharge line, taxed the way the meter is (tax-included CTQ tariffs
 * back the tax out of it), part of the driver's fare. No charge = unchanged.
 */
export function withDispatchCharge(
  tariff: TariffProfile, conditions: string[], charge: { code: string; label: string; amount_cents: number } | null | undefined,
): { tariff: TariffProfile; conditions: string[] } {
  if (!charge || !(charge.amount_cents > 0)) return { tariff, conditions };
  return {
    tariff: { ...tariff, surcharges: [...tariff.surcharges, { code: charge.code, label: charge.label, amount_cents: charge.amount_cents, applies_when: OUT_OF_CITY_CONDITION, taxable: true }] },
    conditions: [...conditions, OUT_OF_CITY_CONDITION],
  };
}

/**
 * Who files the sales tax collected on the fare.
 *  - 'driver': the driver is the supplier and a GST/HST (and QST) registrant, which CRA requires
 *    of taxi and ride-share drivers from their first dollar. The platform collects the tax from
 *    the rider and passes it through in the driver's transfer.
 *  - 'platform': the platform files it (for example under an agency election). The driver's
 *    transfer then excludes tax.
 *  - 'agent': the driver is the supplier (their name and tax numbers go on the receipt), but the
 *    platform collects and remits the tax on the driver's behalf. This is Quebec's model for a
 *    transportation system operator "under agreement" with Revenu Québec (as Uber and Lyft are):
 *    the CTQ won't let a répondant that collects fares electronically operate without that agreement.
 *    The driver's transfer then excludes tax, and the platform gives each driver a period statement.
 * Tax on regulatory fees (QC redevance) always stays with the platform, which remits the fee.
 */
export type TaxRemitter = 'driver' | 'platform' | 'agent';

/** What a trip is charged on: the taxi meter, or the upfront price (parcels). */
export type FareBasis = 'meter' | 'upfront' | 'estimate';

export interface FinalCharge {
  /** The itemised price charged. */
  quote: Quote;
  basis: FareBasis;
  /** What the rider pays: total before tip + the tip chosen at booking. */
  amount_cents: number;
}

/**
 * The price a trip is charged at drop-off.
 * Taxi: the meter for the trip actually driven (the price shown at booking was only an estimate).
 *   Without any meter reading (no phone meter and no GPS trail) the estimate is charged, and
 *   staff see basis 'estimate'.
 * Parcels: the upfront price is final.
 * The tip chosen at booking is kept as an amount.
 */
export function finalCharge(serviceType: ServiceType, booked: Quote, metered: Quote | null): FinalCharge {
  const tip = booked.tip_cents;
  if (serviceType === 'taxi' && metered) {
    const q: Quote = {
      ...metered,
      tip_cents: tip,
      total_cents: metered.total_before_tip_cents + tip,
      driver_payout: { ...metered.driver_payout, net_to_driver_cents: metered.driver_payout.net_to_driver_cents - metered.tip_cents + tip },
    };
    return { quote: q, basis: 'meter', amount_cents: q.total_cents };
  }
  return { quote: booked, basis: serviceType === 'taxi' ? 'estimate' : 'upfront', amount_cents: booked.total_cents };
}

/**
 * The card hold for a metered taxi trip: the estimate plus room for traffic and detours
 * (25%, at least $10), rounded up to the dollar. If the meter still ends above it, the
 * difference is charged separately to the same card.
 */
export function meterHoldCents(estimate: Quote, factor = 1.25, minExtraCents = 1000): number {
  const t = estimate.total_cents;
  return Math.ceil(Math.max(t * factor, t + minExtraCents) / 100) * 100;
}

/** The price range for a metered trip: the estimate, up to 20% more. The apps show riders only the low end. */
export function meterEstimateRange(estimate: Pick<Quote, 'total_cents'>): { low_cents: number; high_cents: number } {
  const t = estimate.total_cents;
  return { low_cents: Math.floor(t / 100) * 100, high_cents: Math.ceil((t * 1.2) / 100) * 100 };
}

/** Sales tax charged on the regulatory fees in a quote, per component. */
export function feeTaxes(q: Pick<Quote, 'fees'>, rules: TaxRules): Map<string, number> {
  // Fees with their own tax on the line (published tax-included price), then the rest at the rates.
  const rest = q.fees.filter((l) => !l.taxes && rules.fees.find((f) => f.code === l.code)?.taxable);
  const out = taxOnTop(rest.reduce((s, l) => s + l.amount_cents, 0), rules.components);
  for (const l of q.fees) for (const [code, v] of Object.entries(l.taxes ?? {})) out.set(code, (out.get(code) ?? 0) + v);
  return out;
}

/** Sales tax charged on the regulatory fees in a quote (kept by the platform with the fee). */
export function feeTaxCents(q: Pick<Quote, 'fees'>, rules: TaxRules): number {
  return [...feeTaxes(q, rules).values()].reduce((s, v) => s + v, 0);
}

/**
 * The amount on the running meter: the metered fare plus the mandatory per-ride fees with their tax,
 * from the start (Georges, 2026-12-28). A Quebec day ride starts at $4.10 + $1.05 = $5.15, night $5.75.
 */
export function meterShownCents(q: Pick<Quote, 'meter_display_cents' | 'fees'>, rules: TaxRules): number {
  return q.meter_display_cents + q.fees.reduce((s, l) => s + l.amount_cents, 0) + feeTaxCents(q, rules);
}

export interface DriverShare {
  /** Fare + surcharges - platform commission (pre-tax). */
  net_cents: number;
  /** Sales tax passed through to the driver (0 when the platform remits, itself or as agent). */
  tax_cents: number;
  /** Sales tax on the fare that the platform collected and remits on the driver's behalf ('agent'). */
  tax_remitted_for_driver_cents: number;
  tip_cents: number;
  /**
   * GST/QST (or HST) TransPo charges the driver on its platform fee, taken from the share and remitted
   * by TransPo (Georges, 2026-12-12: tax on top of the fee). Registered drivers claim it back as input
   * tax credits. 0 when the market turns it off.
   */
  platform_fee_tax_cents: number;
  /** The same, per tax component (GST, QST, HST). */
  platform_fee_taxes: Record<string, number>;
  amount_cents: number;
}

/**
 * What the driver receives from a fare payment. Regulatory fees (and their tax) are remitted
 * by the platform, and the platform commission is taken from the pre-tax fare only.
 */
export function driverShare(q: Quote, rules: TaxRules, remitter: TaxRemitter, opts: { feeTax?: boolean } = {}): DriverShare {
  const net = q.driver_payout.net_to_driver_cents - q.tip_cents;
  const fareTax = Math.max(0, q.tax_total_cents - feeTaxCents(q, rules));
  const tax = remitter === 'driver' ? fareTax : 0;
  const platform_fee_taxes = opts.feeTax ? platformFeeTaxes(q.driver_payout.platform_fee_cents, rules) : {};
  // Never more than what the driver would otherwise receive.
  const feeTax = Math.min(Object.values(platform_fee_taxes).reduce((s, v) => s + v, 0), net + tax + q.tip_cents);
  return {
    net_cents: net, tax_cents: tax, tip_cents: q.tip_cents, amount_cents: net + tax + q.tip_cents - feeTax,
    tax_remitted_for_driver_cents: remitter === 'agent' ? fareTax : 0,
    platform_fee_tax_cents: feeTax, platform_fee_taxes,
  };
}

/** Sales tax on TransPo's platform fee, per component, at the place's rates (GST 5 % + QST 9.975 % in Quebec). */
export function platformFeeTaxes(feeCents: number, rules: Pick<TaxRules, 'components'>): Record<string, number> {
  if (feeCents <= 0) return {};
  return Object.fromEntries(taxOnTop(feeCents, rules.components));
}

/**
 * How much of the driver's transfer to take back for a refund: the same proportion of the
 * transfer as the refund is of the charge, never more than what is left of the transfer.
 */
export function reversalFor(refundCents: number, chargedCents: number, transferCents: number, alreadyReversedCents: number): number {
  if (chargedCents <= 0 || transferCents <= 0) return 0;
  const share = roundCents((transferCents * Math.min(refundCents, chargedCents)) / chargedCents);
  return Math.max(0, Math.min(share, transferCents - alreadyReversedCents));
}
