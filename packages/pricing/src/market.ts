import { roundCents } from './quote';
import type { TaxRemitter } from './settle';
import type { ServiceType, Surcharge } from './types';

/**
 * Markets: what riders see and what TransPo earns, per jurisdiction (most specific wins).
 *
 * TransPo is the platform: it takes the card payments in the app, runs the apps and earns a fee on
 * each paid trip. A market can show riders the name of the licensed taxi company that operates
 * there (Pro Taxi in Gatineau), with "Powered by TransPo" underneath. Elsewhere riders see TransPo.
 *
 * The legal questions (who is the licensed dispatcher, who is the merchant of record, who is the
 * supplier on the receipt, how the fee is invoiced) are not decided in code: they stay settings,
 * see docs/QUEBEC.md "Platform and operator".
 */

/** What riders see: the app's name, a tagline and the "Powered by TransPo" line. French and English. */
export interface MarketBrand {
  /** Name shown at the top of the rider app, on receipts and in texts, e.g. "Pro Taxi". */
  name: string;
  tagline_fr: string | null;
  tagline_en: string | null;
  /** Show "Propulsé par TransPo / Powered by TransPo" under the name. */
  powered_by: boolean;
  /** Logo image URL. null = the app draws a placeholder with the name's initials. */
  logo_url: string | null;
  /** Accent colour, e.g. '#F2B705'. null = the app's own colour. */
  color: string | null;
}

/** TransPo's fee on one paid trip: rate x pre-tax fare + flat amount. Taken from the driver's (or operator's) share. */
export interface FeeRule {
  rate: number;
  flat_cents: number;
}

export interface PlatformFee {
  taxi: FeeRule;
  parcel: FeeRule;
  /** True while the amounts are placeholders that nobody agreed to yet: the portal shows a warning. */
  placeholder: boolean;
}

/** The licensed company that operates in a market (holds the licences, owns or affiliates the taxis). */
export interface Operator {
  code: string;
  legal_name: string;
  display_name: string;
  gst_hst_number: string | null;
  qst_number: string | null;
  /** Quebec enterprise number. */
  neq: string | null;
  /** CTQ registration (répartiteur) or licence number, printed on receipts when set. */
  ctq_number: string | null;
  /** Business address printed under the legal name on receipts and statements. */
  address?: string | null;
  logo_url?: string | null;
  /** What it runs: 'taxi', 'parcel' (deliveries) or both. */
  services?: ServiceType[];
}

/**
 * Receipt settings. The supplier of the ride (whose GST/QST numbers are printed) is not set here:
 * it follows who remits the tax (PAYMENTS_TAX_REMITTER / QC_TAX_REMITTER): the driver by default,
 * TransPo with 'platform'. Making the operator (Pro Taxi) the supplier would also mean paying the
 * operator instead of each driver: an open question, see docs/QUEBEC.md "Platform and operator".
 */
export interface MarketReceipt {
  /** Print the operator ("Exploitant / Operator: Pro Taxi", with its CTQ number) on rider receipts. */
  show_operator: boolean;
}

/**
 * Who remits the sales tax (GST/QST, or HST) on fares in a market. null = the environment default
 * (QC_TAX_REMITTER in Quebec, PAYMENTS_TAX_REMITTER elsewhere). See TaxRemitter.
 */
export interface MarketTax {
  remitter: TaxRemitter | null;
  /**
   * Charge GST/QST (HST) on top of TransPo's platform fee, taken from the driver's share.
   * Missing = on (Georges, 2026-12-12); false turns it off for the market.
   */
  fee_tax?: boolean;
}

/** Whether TransPo's fee carries sales tax in a market (on unless the market turns it off). */
export function feeTaxOn(m: Pick<MarketSettings, 'tax'> | null | undefined): boolean {
  return m?.tax?.fee_tax !== false;
}

/** Parcel options per market. */
export interface MarketParcel {
  /** Express surcharge, fraction of the pre-tax delivery price (0.3 = 30 %), taxed on top. 0 = free. */
  express_rate: number;
}

/** Express parcels cost 30 % more unless a market sets otherwise (Georges, 2026-12-11). */
export const DEFAULT_EXPRESS_RATE = 0.3;

/** The Express line added to parcel quotes in a market (none when the rate is 0). */
export function expressSurcharge(m: Pick<MarketSettings, 'parcel'>): Surcharge | null {
  const rate = m.parcel?.express_rate ?? DEFAULT_EXPRESS_RATE;
  if (!(rate > 0)) return null;
  return { code: 'PARCEL_EXPRESS', label: 'Express (direct, no other stops)', amount_cents: 0, rate, applies_when: 'parcel_express', taxable: true, taxes_included: false };
}

export interface MarketSettings {
  /** market_settings row id (null for the built-in default). */
  id: string | null;
  /** Jurisdiction code the settings belong to, e.g. 'CA-QC'. */
  market: string;
  brand: MarketBrand;
  /** The taxi operator (Pro Taxi in Quebec). */
  operator: Operator | null;
  /** The delivery operator, when deliveries are run by a company (may be the same as the taxi one). */
  parcel_operator?: Operator | null;
  platform_fee: PlatformFee;
  receipt: MarketReceipt;
  tax: MarketTax;
  parcel: MarketParcel;
}

export const TRANSPO_BRAND: MarketBrand = {
  name: 'TransPo',
  tagline_fr: 'Taxi et livraison sur demande',
  tagline_en: 'Taxis and deliveries on demand',
  powered_by: false,
  logo_url: null,
  color: null,
};

/** Settings for places without a market row: TransPo, with the PLATFORM_FEE_RATE commission. */
export function defaultMarket(feeRate = 0): MarketSettings {
  return {
    id: null,
    market: 'default',
    brand: TRANSPO_BRAND,
    operator: null,
    parcel_operator: null,
    platform_fee: { taxi: { rate: feeRate, flat_cents: 0 }, parcel: { rate: feeRate, flat_cents: 0 }, placeholder: false },
    receipt: { show_operator: false },
    tax: { remitter: null },
    parcel: { express_rate: DEFAULT_EXPRESS_RATE },
  };
}

/** The operator that runs a service in a market: the taxi operator for taxis, the delivery operator for parcels. */
export function operatorFor(m: Pick<MarketSettings, 'operator' | 'parcel_operator'> | null | undefined, service: ServiceType): Operator | null {
  if (!m) return null;
  return service === 'parcel' ? m.parcel_operator ?? null : m.operator;
}

export const TAX_REMITTERS: readonly TaxRemitter[] = ['driver', 'agent', 'platform'];

export function isTaxRemitter(x: unknown): x is TaxRemitter {
  return typeof x === 'string' && (TAX_REMITTERS as readonly string[]).includes(x);
}

/**
 * The GST/QST mode for one trip: the driver's own exception if staff set one, else the market's
 * setting, else the environment default. Staff choose; the code never decides the legal answer.
 */
export function resolveTaxRemitter(driverOverride: string | null | undefined, market: Pick<MarketSettings, 'tax'> | null | undefined, envDefault: TaxRemitter): TaxRemitter {
  if (isTaxRemitter(driverOverride)) return driverOverride;
  if (isTaxRemitter(market?.tax?.remitter)) return market!.tax.remitter;
  return envDefault;
}

export function feeRuleFor(m: MarketSettings, serviceType: ServiceType): FeeRule {
  return m.platform_fee[serviceType];
}

/** The fee on a pre-tax fare, as quote() computes it (rate + flat, at most the fare + surcharges). */
export function platformFeeCents(rule: FeeRule, farePreTaxCents: number, surchargesCents = 0): number {
  return Math.max(0, Math.min(roundCents(farePreTaxCents * rule.rate) + rule.flat_cents, farePreTaxCents + surchargesCents));
}

/** "Propulsé par TransPo" / "Powered by TransPo", or null when the brand is TransPo itself. */
export function poweredByLine(b: MarketBrand, lang: 'fr' | 'en'): string | null {
  if (!b.powered_by || b.name === TRANSPO_BRAND.name) return null;
  return lang === 'fr' ? 'Propulsé par TransPo' : 'Powered by TransPo';
}

/** Checks an Express rate read from the database or an admin form (0 to 100 %). */
export function validExpressRate(x: unknown): x is number {
  return typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= 1;
}

/** Checks a fee rule read from the database or an admin form. */
export function validFeeRule(r: unknown): r is FeeRule {
  const x = r as FeeRule;
  return !!x && Number.isFinite(x.rate) && x.rate >= 0 && x.rate < 1 && Number.isInteger(x.flat_cents) && x.flat_cents >= 0 && x.flat_cents <= 10_000;
}
