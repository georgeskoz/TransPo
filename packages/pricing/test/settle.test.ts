import { describe, expect, it } from 'vitest';
import { driverShare, feeTaxCents, finalCharge, mergeTaxRules, quote, reversalFor } from '../src/index';
import { CTQ_DAY, OTTAWA_TAXI, PARCEL_V1_DAY, QC_TAX, ON_TAX, OTTAWA_TAX } from '../src/presets';

const ottawaRules = mergeTaxRules([OTTAWA_TAX, ON_TAX]);
const ottawa = (distance_m: number, extra: object = {}) =>
  quote(OTTAWA_TAXI, ottawaRules, { service_type: 'taxi', operator_type: 'taxi', distance_m, wait_seconds: 0, ...extra });

describe('finalCharge: taxi upfront price is a ceiling', () => {
  const upfront = ottawa(10_000, { tip_rate: 0.1 });

  it('charges the meter when the trip came in cheaper, keeping the tip chosen at booking', () => {
    const metered = ottawa(8_000, { tip_rate: 0.1 });
    const f = finalCharge('taxi', upfront, metered);
    expect(f.capped_by_meter).toBe(true);
    expect(f.quote.total_before_tip_cents).toBe(metered.total_before_tip_cents);
    expect(f.quote.tip_cents).toBe(upfront.tip_cents);
    expect(f.amount_cents).toBe(metered.total_before_tip_cents + upfront.tip_cents);
    expect(f.amount_cents).toBeLessThan(upfront.total_cents);
    // The driver's side carries the booked tip too.
    const metered0 = ottawa(8_000);
    const g = finalCharge('taxi', upfront, metered0);
    expect(g.quote.driver_payout.net_to_driver_cents).toBe(metered0.driver_payout.net_to_driver_cents + upfront.tip_cents);
  });

  it('never charges more than the upfront price when the meter ran higher', () => {
    const f = finalCharge('taxi', upfront, ottawa(15_000));
    expect(f.capped_by_meter).toBe(false);
    expect(f.amount_cents).toBe(upfront.total_cents);
  });

  it('charges the upfront price when there is no meter reading', () => {
    expect(finalCharge('taxi', upfront, null).amount_cents).toBe(upfront.total_cents);
  });

  it('keeps the upfront price for parcels', () => {
    const p = quote(PARCEL_V1_DAY, ottawaRules, { service_type: 'parcel', operator_type: 'ptc', distance_m: 10_000, wait_seconds: 0 });
    const cheaper = quote(PARCEL_V1_DAY, ottawaRules, { service_type: 'parcel', operator_type: 'ptc', distance_m: 2_000, wait_seconds: 0 });
    expect(finalCharge('parcel', p, cheaper).amount_cents).toBe(p.total_cents);
  });
});

describe('driverShare', () => {
  it('Ottawa: driver gets the fare less commission, plus the HST they must remit, plus the tip', () => {
    const q = ottawa(10_000, { tip_rate: 0.15, platform_fee_rate: 0.2 });
    const s = driverShare(q, ottawaRules, 'driver');
    expect(s.net_cents).toBe(q.fare_cents - q.driver_payout.platform_fee_cents);
    expect(s.tax_cents).toBe(q.tax_total_cents);
    expect(s.tip_cents).toBe(q.tip_cents);
    expect(s.amount_cents).toBe(s.net_cents + s.tax_cents + s.tip_cents);
    // The rider total covers the transfer plus the platform's commission.
    expect(q.total_cents - s.amount_cents).toBe(q.driver_payout.platform_fee_cents + q.fees.reduce((a, f) => a + f.amount_cents, 0));
  });

  it('Gatineau: GST/QST on the $0.90 redevance stays with the platform', () => {
    const q = quote(CTQ_DAY, QC_TAX, { service_type: 'taxi', operator_type: 'taxi', distance_m: 10_000, wait_seconds: 240 });
    expect(feeTaxCents(q, QC_TAX)).toBe(5 + 9);
    const s = driverShare(q, QC_TAX, 'driver');
    expect(s.tax_cents).toBe(q.tax_total_cents - 14);
    // Driver share + redevance + its tax = what the rider paid.
    expect(s.amount_cents + 90 + 14).toBe(q.total_cents);
  });

  it('excludes tax when the platform remits it', () => {
    const q = ottawa(10_000);
    expect(driverShare(q, ottawaRules, 'platform').tax_cents).toBe(0);
  });
});

describe('reversalFor', () => {
  it('takes back the same share of the transfer as the refund is of the charge', () => {
    expect(reversalFor(1000, 4000, 3000, 0)).toBe(750);
    expect(reversalFor(4000, 4000, 3000, 0)).toBe(3000);
  });
  it('never reverses more than is left', () => {
    expect(reversalFor(4000, 4000, 3000, 2500)).toBe(500);
    expect(reversalFor(100, 0, 3000, 0)).toBe(0);
  });
});
