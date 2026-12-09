import type { Quote, TaxRemitter } from '@transpo/pricing';

export interface ReceiptLine { code: string; label: string; amount_cents: number }

/**
 * The receipt stored when a fare is captured. Receipts are immutable: refunds and tips added later
 * are shown next to it (see PaymentsService.receipt), never written into it.
 * Lines are bilingual-ready codes plus labels; apps translate the codes they know.
 */
export function buildReceipt(
  t: {
    id: string; service_type: 'taxi' | 'parcel'; operator_type: string; pickup_address: string | null; dropoff_address: string | null;
    requested_at: Date; completed_at: Date | null; distance_m: number; quote: Quote; final_quote: (Quote & { fare_basis?: string }) | null;
    meter?: { distance_m: number; wait_seconds: number; source: string } | null;
    charged_cents: number | null; jurisdiction_code: string; driver_name: string | null;
    driver_gst_hst_number: string | null; driver_qst_number: string | null;
  },
  opts: { remitter: TaxRemitter; platform: { name: string; gst_hst_number: string | null; qst_number: string | null } },
) {
  const q = t.final_quote ?? t.quote;
  const lines: ReceiptLine[] = [
    { code: 'FARE', label: t.service_type === 'taxi' ? 'Fare' : 'Delivery', amount_cents: q.fare_cents },
    ...q.surcharges,
    ...q.fees,
    ...q.taxes.filter((x) => x.amount_cents !== 0),
  ];
  if (q.tip_cents) lines.push({ code: 'TIP', label: 'Tip', amount_cents: q.tip_cents });
  // Who the tax numbers belong to: the supplier who files the tax on the fare.
  const supplier = opts.remitter === 'driver'
    ? { name: t.driver_name, gst_hst_number: t.driver_gst_hst_number, qst_number: t.driver_qst_number }
    : { name: opts.platform.name, gst_hst_number: opts.platform.gst_hst_number, qst_number: opts.platform.qst_number };
  return {
    trip_id: t.id,
    service_type: t.service_type,
    jurisdiction_code: t.jurisdiction_code,
    pickup_address: t.pickup_address,
    dropoff_address: t.dropoff_address,
    requested_at: t.requested_at,
    completed_at: t.completed_at,
    distance_m: t.distance_m,
    currency: 'CAD',
    lines,
    subtotal_cents: q.subtotal_cents,
    tax_total_cents: q.tax_total_cents,
    total_cents: t.charged_cents ?? q.total_cents,
    /** On a tax-included (CTQ) meter, what the meter showed. */
    meter_display_cents: q.meter_display_cents,
    /** Taxi: the estimate shown at booking. Parcel: the upfront price. */
    estimate_total_cents: t.quote.total_cents,
    /** 'meter' (taxi), 'upfront' (parcel), or 'estimate' (taxi with no meter reading at all). */
    fare_basis: t.final_quote?.fare_basis ?? (t.service_type === 'taxi' ? 'estimate' : 'upfront'),
    /** Taxi: what the meter measured. */
    meter: t.meter ? { distance_m: t.meter.distance_m, wait_seconds: t.meter.wait_seconds } : null,
    supplier,
    /** Regulatory fees are collected and remitted by the platform. */
    platform: opts.platform,
  };
}
