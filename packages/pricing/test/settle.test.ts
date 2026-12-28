import { describe, expect, it } from 'vitest';
import { driverShare, feeTaxCents, finalCharge, mergeTaxRules, meterEstimateRange, meterHoldCents, meterShownCents, quote, reversalFor, withDispatchCharge, lineLabel } from '../src/index';
import { CTQ_DAY, CTQ_NIGHT, OTTAWA_TAXI, PARCEL_V1_DAY, QC_TAX, ON_TAX, OTTAWA_TAX } from '../src/presets';

const ottawaRules = mergeTaxRules([OTTAWA_TAX, ON_TAX]);
const ottawa = (distance_m: number, extra: object = {}) =>
  quote(OTTAWA_TAXI, ottawaRules, { service_type: 'taxi', operator_type: 'taxi', distance_m, wait_seconds: 0, ...extra });

describe('finalCharge: taxis pay the meter, parcels the upfront price', () => {
  const estimate = ottawa(10_000, { tip_rate: 0.1 });

  it('charges the meter when the trip came in cheaper, keeping the tip chosen at booking', () => {
    const metered = ottawa(8_000, { tip_rate: 0.1 });
    const f = finalCharge('taxi', estimate, metered);
    expect(f.basis).toBe('meter');
    expect(f.quote.total_before_tip_cents).toBe(metered.total_before_tip_cents);
    expect(f.quote.tip_cents).toBe(estimate.tip_cents);
    expect(f.amount_cents).toBe(metered.total_before_tip_cents + estimate.tip_cents);
    // The driver's side carries the booked tip too.
    const metered0 = ottawa(8_000);
    const g = finalCharge('taxi', estimate, metered0);
    expect(g.quote.driver_payout.net_to_driver_cents).toBe(metered0.driver_payout.net_to_driver_cents + estimate.tip_cents);
  });

  it('charges the meter when it ran above the estimate', () => {
    const metered = ottawa(15_000);
    const f = finalCharge('taxi', estimate, metered);
    expect(f.basis).toBe('meter');
    expect(f.amount_cents).toBe(metered.total_before_tip_cents + estimate.tip_cents);
    expect(f.amount_cents).toBeGreaterThan(estimate.total_cents);
  });

  it('falls back to the estimate when there is no meter reading at all', () => {
    expect(finalCharge('taxi', estimate, null)).toMatchObject({ basis: 'estimate', amount_cents: estimate.total_cents });
  });

  it('keeps the upfront price for parcels', () => {
    const p = quote(PARCEL_V1_DAY, ottawaRules, { service_type: 'parcel', operator_type: 'ptc', distance_m: 10_000, wait_seconds: 0 });
    const cheaper = quote(PARCEL_V1_DAY, ottawaRules, { service_type: 'parcel', operator_type: 'ptc', distance_m: 2_000, wait_seconds: 0 });
    expect(finalCharge('parcel', p, cheaper)).toMatchObject({ basis: 'upfront', amount_cents: p.total_cents });
  });
});

describe('meter hold and estimate range', () => {
  it('holds the estimate plus 25% (at least $10), rounded up to the dollar', () => {
    const q = ottawa(10_000); // about $34
    expect(meterHoldCents(q)).toBe(Math.ceil(Math.max(q.total_cents * 1.25, q.total_cents + 1000) / 100) * 100);
    expect(meterHoldCents(q) % 100).toBe(0);
    const short = ottawa(1_000);
    expect(meterHoldCents(short)).toBeGreaterThanOrEqual(short.total_cents + 1000);
  });
  it('shows a range from the estimate to 20% more', () => {
    const q = ottawa(10_000);
    const r = meterEstimateRange(q);
    expect(r.low_cents).toBeLessThanOrEqual(q.total_cents);
    expect(r.high_cents).toBeGreaterThanOrEqual(q.total_cents * 1.2);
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

  it('Quebec meter starts at $5.15 by day and $5.75 at night, and equals the price charged', () => {
    const at = (t: typeof CTQ_DAY, distance_m = 0) => quote(t, QC_TAX, { service_type: 'taxi', operator_type: 'taxi', distance_m, wait_seconds: 0 });
    expect(meterShownCents(at(CTQ_DAY), QC_TAX)).toBe(515);
    expect(meterShownCents(at(CTQ_NIGHT), QC_TAX)).toBe(575);
    const ride = at(CTQ_DAY, 7_382);
    expect(meterShownCents(ride, QC_TAX)).toBe(ride.total_cents);
    // Ottawa has no per-ride fee on taxis: the meter is the fare.
    const ott = quote(OTTAWA_TAXI, ottawaRules, { service_type: 'taxi', operator_type: 'taxi', distance_m: 0, wait_seconds: 0 });
    expect(meterShownCents(ott, ottawaRules)).toBe(380);
  });

  it('Gatineau: GST/QST on the $0.90 redevance stays with the platform', () => {
    const q = quote(CTQ_DAY, QC_TAX, { service_type: 'taxi', operator_type: 'taxi', distance_m: 10_000, wait_seconds: 240 });
    expect(feeTaxCents(q, QC_TAX)).toBe(5 + 10);
    const s = driverShare(q, QC_TAX, 'driver');
    expect(s.tax_cents).toBe(q.tax_total_cents - 15);
    // Driver share + redevance + its tax = what the rider paid.
    expect(s.amount_cents + 90 + 15).toBe(q.total_cents);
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

describe('out-of-city dispatch charge', () => {
  const qcRules = mergeTaxRules([QC_TAX]);
  const meter = (charge?: { code: string; label: string; amount_cents: number } | null) => {
    const { tariff, conditions } = withDispatchCharge(CTQ_DAY, [], charge);
    return quote(tariff, qcRules, { service_type: 'taxi', operator_type: 'taxi', distance_m: 6_000, wait_seconds: 60, conditions, platform_fee_rate: 0.25 });
  };

  it('changes nothing when no amount is set', () => {
    expect(meter(null)).toEqual(meter(undefined));
    expect(meter({ code: 'OUT_OF_CITY_DISPATCH', label: 'x', amount_cents: 0 }).surcharges).toEqual([]);
  });

  it('adds one line to the meter, taxed like the CTQ meter (tax included), for the driver, with no platform fee on it', () => {
    const none = meter(null);
    const q = meter({ code: 'OUT_OF_CITY_DISPATCH', label: 'Out-of-city dispatch charge', amount_cents: 500 });
    expect(q.surcharges).toHaveLength(1);
    expect(q.surcharges[0]!.code).toBe('OUT_OF_CITY_DISPATCH');
    // $5.00 tax included: the rider pays exactly $5 more, the line shows it before tax.
    expect(q.total_before_tip_cents - none.total_before_tip_cents).toBe(500);
    expect(q.surcharges[0]!.amount_cents).toBeLessThan(500);
    expect(q.driver_payout.platform_fee_cents).toBe(none.driver_payout.platform_fee_cents);
    expect(q.driver_payout.net_to_driver_cents - none.driver_payout.net_to_driver_cents).toBe(q.surcharges[0]!.amount_cents);
    expect(lineLabel('OUT_OF_CITY_DISPATCH', 'x', 'fr')).toBe('Frais de déplacement hors ville');
  });
});
