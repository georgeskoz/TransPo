import { roundCents } from './quote';
import type { Quote, TaxRules } from './types';

/** True for Quebec and anything inside it (CA-QC, CA-QC-GATINEAU...). */
export function isQuebec(jurisdictionCode: string | null | undefined): boolean {
  return !!jurisdictionCode && (jurisdictionCode === 'CA-QC' || jurisdictionCode.startsWith('CA-QC-'));
}

/**
 * Pricing types Revenu Québec asks to print on a passenger-transport invoice ("type de tarification").
 * Short and long labels as published by Revenu Québec (mandatory billing, "Particularités").
 */
export const QC_PRICING_TYPES = {
  /** Fare from a taximeter. */
  taximeter: { short: 'Tarif taxi.', long: 'Tarif calculé par taximètre' },
  /** Fare set by an application (upfront price, s. 93 of the Act). */
  application: { short: 'Tarif app.', long: 'Tarif calculé par application' },
  /** Odometer, no taximeter. */
  odometer: { short: 'Tarif odo.', long: 'Tarif calculé par odomètre' },
  /** Fixed by regulation (e.g. airport flat rates). */
  regulated_fixed: { short: 'Tarif fixe r.', long: 'Tarif fixe par règlement' },
} as const;
export type QcPricingType = keyof typeof QC_PRICING_TYPES;

/**
 * Which pricing type a trip's final price used. A taxi ride charged on its meter reading is
 * "taximeter"; a price set by the app before the ride is "application".
 * Caution: whether the driver app's GPS meter counts as a taximeter for Revenu Québec and the CTQ
 * (which seal physical taximeters) is an open question, see docs/QUEBEC.md.
 */
export function qcPricingType(q: Quote & { pricing_basis?: string; capped_by_meter?: boolean }, serviceType: 'taxi' | 'parcel'): QcPricingType {
  if (serviceType === 'taxi' && (q.pricing_basis === 'meter' || q.capped_by_meter)) return 'taximeter';
  return 'application';
}

/** GST and QST on the fare and surcharges only (not on regulatory fees such as the redevance). */
export function fareTaxes(q: Quote, rules: TaxRules): { gst_cents: number; qst_cents: number } {
  const all = new Map(q.taxes.map((t) => [t.code, t.amount_cents]));
  // Tax on fees, split per component the same way it was charged.
  const feeBase = q.fees.reduce((s, l) => s + (rules.fees.find((f) => f.code === l.code)?.taxable ? l.amount_cents : 0), 0);
  const feeTax = (code: string) => {
    const c = rules.components.find((x) => x.code === code);
    return c ? roundCents(feeBase * c.rate) : 0;
  };
  return {
    gst_cents: Math.max(0, (all.get('GST') ?? 0) - feeTax('GST')),
    qst_cents: Math.max(0, (all.get('QST') ?? 0) - feeTax('QST')),
  };
}

/**
 * Quick Method of accounting: the tax a driver reports is a flat rate of their tax-included sales,
 * instead of the tax collected minus input tax credits. Revenu Québec has drivers related to an
 * operator under agreement report these amounts, which the operator computes for them.
 * Default rates are the published service-business rates for supplies made in Quebec
 * (GST 3.6 %, QST 6.6 %); the agreement with Revenu Québec may set its own, so they are settings.
 */
export interface QuickMethodRates { gst: number; qst: number }
export const DEFAULT_QC_QUICK_METHOD: QuickMethodRates = { gst: 0.036, qst: 0.066 };

export function quickMethodAmounts(taxIncludedSalesCents: number, rates: QuickMethodRates = DEFAULT_QC_QUICK_METHOD) {
  return {
    gst_cents: roundCents(taxIncludedSalesCents * rates.gst),
    qst_cents: roundCents(taxIncludedSalesCents * rates.qst),
  };
}
