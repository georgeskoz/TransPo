import { roundCents, taxOnTop } from './quote';
import type { Quote, ServiceType, TaxRules } from './types';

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

export interface FinalCharge {
  /** The itemised price charged (the upfront quote, or the meter when it came in lower). */
  quote: Quote;
  /** True when the meter came in below the upfront price and the rider pays the meter. */
  capped_by_meter: boolean;
  /** What the rider pays: total before tip + the tip chosen at booking. */
  amount_cents: number;
}

/**
 * The price a trip is charged at drop-off.
 * Taxi: the upfront price is a ceiling. If the meter for the distance actually driven is lower,
 * the rider pays the meter; if it is higher, the rider still pays the upfront price.
 * Parcels: the upfront price is final.
 * The tip chosen at booking is kept as an amount, never more than was authorised.
 */
export function finalCharge(serviceType: ServiceType, upfront: Quote, metered: Quote | null): FinalCharge {
  const tip = upfront.tip_cents;
  if (serviceType === 'taxi' && metered && metered.total_before_tip_cents < upfront.total_before_tip_cents) {
    const q: Quote = {
      ...metered,
      tip_cents: tip,
      total_cents: metered.total_before_tip_cents + tip,
      driver_payout: { ...metered.driver_payout, net_to_driver_cents: metered.driver_payout.net_to_driver_cents - metered.tip_cents + tip },
    };
    return { quote: q, capped_by_meter: true, amount_cents: q.total_cents };
  }
  return { quote: upfront, capped_by_meter: false, amount_cents: upfront.total_cents };
}

/** Sales tax charged on the regulatory fees in a quote (kept by the platform with the fee). */
export function feeTaxCents(q: Quote, rules: TaxRules): number {
  const taxable = q.fees.reduce((s, line) => {
    const f = rules.fees.find((x) => x.code === line.code);
    return s + (f?.taxable ? line.amount_cents : 0);
  }, 0);
  if (!taxable) return 0;
  return [...taxOnTop(taxable, rules.components).values()].reduce((s, v) => s + v, 0);
}

export interface DriverShare {
  /** Fare + surcharges - platform commission (pre-tax). */
  net_cents: number;
  /** Sales tax passed through to the driver (0 when the platform remits, itself or as agent). */
  tax_cents: number;
  /** Sales tax on the fare that the platform collected and remits on the driver's behalf ('agent'). */
  tax_remitted_for_driver_cents: number;
  tip_cents: number;
  amount_cents: number;
}

/**
 * What the driver receives from a fare payment. Regulatory fees (and their tax) are remitted
 * by the platform, and the platform commission is taken from the pre-tax fare only.
 */
export function driverShare(q: Quote, rules: TaxRules, remitter: TaxRemitter): DriverShare {
  const net = q.driver_payout.net_to_driver_cents - q.tip_cents;
  const fareTax = Math.max(0, q.tax_total_cents - feeTaxCents(q, rules));
  const tax = remitter === 'driver' ? fareTax : 0;
  return {
    net_cents: net, tax_cents: tax, tip_cents: q.tip_cents, amount_cents: net + tax + q.tip_cents,
    tax_remitted_for_driver_cents: remitter === 'agent' ? fareTax : 0,
  };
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
