import { describe, expect, it } from 'vitest';
import { driverShare, fareTaxes, feeTaxCents, isQuebec, qcPricingType, quickMethodAmounts, quote } from '../src/index';
import { CTQ_DAY, QC_TAX } from '../src/presets';

const gatineau = (distance_m: number, extra: object = {}) =>
  quote(CTQ_DAY, QC_TAX, { service_type: 'taxi', operator_type: 'taxi', distance_m, wait_seconds: 240, ...extra });

describe('Quebec helpers', () => {
  it('recognises Quebec jurisdictions', () => {
    expect(isQuebec('CA-QC')).toBe(true);
    expect(isQuebec('CA-QC-GATINEAU')).toBe(true);
    expect(isQuebec('CA-ON-OTTAWA')).toBe(false);
    expect(isQuebec(null)).toBe(false);
  });

  it('splits GST and QST between the fare and the redevance', () => {
    const q = gatineau(10_000);
    const t = fareTaxes(q, QC_TAX);
    const gst = q.taxes.find((x) => x.code === 'GST')!.amount_cents;
    const qst = q.taxes.find((x) => x.code === 'QST')!.amount_cents;
    // Redevance $0.90: GST 5 ¢, QST 10 ¢ ($1.05 with tax) stay with the platform.
    expect(gst - t.gst_cents).toBe(5);
    expect(qst - t.qst_cents).toBe(10);
    expect(t.gst_cents + t.qst_cents).toBe(q.tax_total_cents - feeTaxCents(q, QC_TAX));
  });

  it('agent model: the driver is paid without tax, and the tax collected for them is recorded', () => {
    const q = gatineau(10_000, { tip_rate: 0.1, platform_fee_rate: 0.2 });
    const s = driverShare(q, QC_TAX, 'agent');
    expect(s.tax_cents).toBe(0);
    expect(s.tax_remitted_for_driver_cents).toBe(q.tax_total_cents - feeTaxCents(q, QC_TAX));
    expect(s.amount_cents).toBe(s.net_cents + s.tip_cents);
    // 'driver' passes the same tax through instead.
    expect(driverShare(q, QC_TAX, 'driver').tax_cents).toBe(s.tax_remitted_for_driver_cents);
    expect(driverShare(q, QC_TAX, 'driver').tax_remitted_for_driver_cents).toBe(0);
  });

  it('names the pricing type Revenu Québec wants on the invoice', () => {
    const q = gatineau(5_000);
    expect(qcPricingType(q, 'taxi')).toBe('application');
    expect(qcPricingType({ ...q, fare_basis: 'meter' }, 'taxi')).toBe('taximeter');
    expect(qcPricingType({ ...q, fare_basis: 'estimate' }, 'taxi')).toBe('application');
    expect(qcPricingType({ ...q, fare_basis: 'meter' }, 'parcel')).toBe('application');
  });

  it('computes Quick Method amounts on tax-included sales', () => {
    expect(quickMethodAmounts(10_000)).toEqual({ gst_cents: 360, qst_cents: 660 });
    expect(quickMethodAmounts(10_000, { gst: 0.04, qst: 0.07 })).toEqual({ gst_cents: 400, qst_cents: 700 });
  });
});
