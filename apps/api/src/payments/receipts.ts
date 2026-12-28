import { isQuebec, lineLabel, operatorFor, poweredByLine, QC_PRICING_TYPES, qcPricingType, TRANSPO_BRAND, type MarketSettings, type Quote, type TaxRemitter } from '@transpo/pricing';

export interface ReceiptLine { code: string; label: string; label_fr: string; label_en: string; amount_cents: number }

/** Every line carries French and English names (see LINE_LABELS); unknown codes keep the tariff's own label. */
function line(code: string, fallback: string, amount: number, labelCode = code): ReceiptLine {
  const fr = lineLabel(labelCode, fallback, 'fr');
  const en = lineLabel(labelCode, fallback, 'en');
  return { code, label: en, label_fr: fr, label_en: en, amount_cents: amount };
}

/**
 * The receipt stored when a fare is captured. Receipts are immutable: refunds and tips added later
 * are shown next to it (see PaymentsService.receipt), never written into it, and so are the
 * Revenu Québec transaction details for Quebec rides (see quebec/billing.ts).
 * Every line carries French and English labels. Quebec receipts are French first (Charter of the
 * French language: French at least as prominent as any other language).
 */
export function buildReceipt(
  t: {
    id: string; service_type: 'taxi' | 'parcel'; operator_type: string; pickup_address: string | null; dropoff_address: string | null;
    requested_at: Date; completed_at: Date | null; distance_m: number; quote: Quote; final_quote: (Quote & { fare_basis?: string }) | null;
    meter?: { distance_m: number; wait_seconds: number; source: string } | null;
    charged_cents: number | null; jurisdiction_code: string; driver_name: string | null;
    /** 'cash' = paid to the driver at drop-off; otherwise paid in the app. */
    payment_method?: string | null;
    /** Promo code used and the discount taken off the total (rides paid in the app). */
    promo_code?: string | null; promo_discount_cents?: number | null;
    driver_gst_hst_number: string | null; driver_qst_number: string | null;
  },
  opts: {
    remitter: TaxRemitter; platform: { name: string; gst_hst_number: string | null; qst_number: string | null };
    /** The market the trip was booked under: brand at the top, operator line. null = TransPo. */
    market?: MarketSettings | null;
  },
) {
  const q = t.final_quote ?? t.quote;
  const lines: ReceiptLine[] = [
    line('FARE', t.service_type === 'taxi' ? 'Fare' : 'Delivery', q.fare_cents, t.service_type === 'taxi' ? 'FARE_TAXI' : 'FARE_PARCEL'),
    ...q.surcharges.map((s) => line(s.code, s.label, s.amount_cents)),
    ...q.fees.map((f) => line(f.code, f.label, f.amount_cents)),
    ...q.taxes.filter((x) => x.amount_cents !== 0).map((x) => line(x.code, x.label, x.amount_cents)),
  ];
  if (q.tip_cents) lines.push(line('TIP', 'Tip', q.tip_cents));
  if (t.promo_discount_cents) lines.push(line('PROMO', 'Promotion', -t.promo_discount_cents));
  // Delivery receipts are TransPo's (Mr. Kozah 2026-12-19): TransPo's brand, legal name and tax
  // numbers, never an operator. Operators (Pro Taxi...) appear on taxi receipts only.
  const parcel = t.service_type === 'parcel';
  // Who the tax numbers belong to: the supplier of the ride. That is the driver, unless the
  // platform itself is the supplier; as the driver's agent (Quebec) it only remits for them.
  const supplier = opts.remitter !== 'platform' && !parcel
    ? { name: t.driver_name, gst_hst_number: t.driver_gst_hst_number, qst_number: t.driver_qst_number }
    : { name: opts.platform.name, gst_hst_number: opts.platform.gst_hst_number, qst_number: opts.platform.qst_number };
  const runBy = parcel ? null : operatorFor(opts.market, 'taxi');
  const marketBrand = opts.market?.brand ?? TRANSPO_BRAND;
  const brand = parcel ? TRANSPO_BRAND : { ...marketBrand, logo_url: marketBrand.logo_url ?? runBy?.logo_url ?? null };
  const op = opts.market?.receipt.show_operator ? runBy : null;
  const quebec = isQuebec(t.jurisdiction_code);
  const passenger = t.service_type === 'taxi';
  const pricingType = qcPricingType(q, t.service_type);
  const cash = t.payment_method === 'cash';
  return {
    trip_id: t.id,
    /** Name at the top of the receipt (Pro Taxi in Quebec), with "Powered by TransPo" under it. */
    brand: {
      name: brand.name, logo_url: brand.logo_url, color: brand.color,
      powered_by_fr: poweredByLine(brand, 'fr'), powered_by_en: poweredByLine(brand, 'en'),
    },
    /**
     * The company running the service (taxi or delivery operator), under its legal name, with its
     * address and GST/QST numbers, when the market prints it. The brand above stays the display name.
     */
    operator: op ? {
      name: op.legal_name, legal_name: op.legal_name, address: op.address ?? null,
      gst_hst_number: op.gst_hst_number, qst_number: op.qst_number, ctq_number: op.ctq_number, neq: op.neq,
    } : null,
    service_type: t.service_type,
    jurisdiction_code: t.jurisdiction_code,
    /** Language to print first. Quebec receipts are French first; elsewhere the reader's language. */
    primary_language: quebec ? 'fr' : null,
    pickup_address: t.pickup_address,
    dropoff_address: t.dropoff_address,
    requested_at: t.requested_at,
    completed_at: t.completed_at,
    distance_m: t.distance_m,
    currency: 'CAD',
    lines,
    /** Before tax; includes regulatory fees such as the redevance (Revenu Québec wants it that way). */
    subtotal_cents: q.subtotal_cents,
    tax_total_cents: q.tax_total_cents,
    total_cents: t.charged_cents ?? q.total_cents,
    /** The metered fare alone (tax included on a CTQ meter), without the redevance. */
    meter_display_cents: q.meter_display_cents,
    /** Taxi: the estimate shown at booking. Parcel: the upfront price. */
    estimate_total_cents: t.quote.total_cents,
    /** 'meter' (taxi), 'upfront' (parcel), or 'estimate' (taxi with no meter reading at all). */
    fare_basis: t.final_quote?.fare_basis ?? (t.service_type === 'taxi' ? 'estimate' : 'upfront'),
    /** Taxi: what the meter measured. */
    meter: t.meter ? { distance_m: t.meter.distance_m, wait_seconds: t.meter.wait_seconds } : null,
    /** 'cash' (paid to the driver), 'invoice' (billed to a company account) or 'card' (paid in the app). */
    payment_method: t.payment_method === 'invoice' ? 'invoice' : cash ? 'cash' : 'card',
    /** Promo code and the discount taken off what the rider paid (TransPo's or the driver's share pays it, not the taxes). */
    promo: t.promo_discount_cents ? { code: t.promo_code ?? null, discount_cents: t.promo_discount_cents } : null,
    supplier,
    tax_remitter: opts.remitter,
    /** The platform that takes the payment in the app; regulatory fees are collected and remitted by it. */
    platform: opts.platform,
    /**
     * Quebec passenger rides: the mentions Revenu Québec's mandatory billing asks for. The
     * transaction numbers and QR code come from the sales-recording transaction, added when read.
     */
    qc_invoice: quebec && passenger ? {
      pricing_type: pricingType,
      pricing_type_label: QC_PRICING_TYPES[pricingType].long,
      pricing_type_short: QC_PRICING_TYPES[pricingType].short,
      // F = GST applies, P = QST applies; FP = both.
      tax_mention: 'FP',
      payment_mention: cash ? 'Paiement : argent comptant' : 'Paiement : carte de crédit (application)',
      document_label: 'Facture originale – Payée',
    } : null,
  };
}
