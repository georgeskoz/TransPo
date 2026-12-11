import { describe, expect, it } from 'vitest';
import { defaultMarket, driverShare, finalCharge, mergeTaxRules, platformFeeCents, poweredByLine, quote, TRANSPO_BRAND, validFeeRule } from '../src/index';
import { CTQ_DAY, PARCEL_V1_DAY, QC_TAX } from '../src/presets';

const qcRules = mergeTaxRules([QC_TAX]);
const gatineau = (distance_m: number, extra: object = {}) =>
  quote(CTQ_DAY, qcRules, { service_type: 'taxi', operator_type: 'taxi', distance_m, wait_seconds: 0, ...extra });

describe('platform fee: rate + flat per trip', () => {
  it('adds the flat amount to the percentage and records the rule on the quote', () => {
    const q = gatineau(10_000, { platform_fee_rate: 0.1, platform_fee_flat_cents: 50 });
    expect(q.driver_payout.platform_fee_cents).toBe(Math.round(q.fare_cents * 0.1) + 50);
    expect(q.driver_payout.platform_fee_rate).toBe(0.1);
    expect(q.driver_payout.platform_fee_flat_cents).toBe(50);
    expect(q.driver_payout.platform_fee_cents).toBe(platformFeeCents({ rate: 0.1, flat_cents: 50 }, q.fare_cents));
  });

  it('is never charged to the rider', () => {
    const a = gatineau(10_000);
    const b = gatineau(10_000, { platform_fee_rate: 0.2, platform_fee_flat_cents: 100 });
    expect(b.total_cents).toBe(a.total_cents);
    expect(b.driver_payout.net_to_driver_cents).toBe(a.driver_payout.net_to_driver_cents - b.driver_payout.platform_fee_cents);
  });

  it('a flat-only fee works, and never takes more than the fare', () => {
    const q = gatineau(500, { platform_fee_flat_cents: 100_000 });
    expect(q.driver_payout.platform_fee_cents).toBe(q.fare_cents);
    expect(q.driver_payout.net_to_driver_cents).toBe(0);
  });

  it('comes out of the driver transfer; the tax stays whole', () => {
    const q = gatineau(10_000, { tip_rate: 0.1, platform_fee_rate: 0.1, platform_fee_flat_cents: 25 });
    const s = driverShare(q, qcRules, 'driver');
    expect(s.net_cents).toBe(q.fare_cents - q.driver_payout.platform_fee_cents);
    expect(s.amount_cents).toBe(s.net_cents + s.tax_cents + q.tip_cents);
  });

  it('the meter price keeps the booked fee rule', () => {
    const booked = gatineau(10_000, { platform_fee_rate: 0.1, platform_fee_flat_cents: 50 });
    const metered = gatineau(14_000, {
      platform_fee_rate: booked.driver_payout.platform_fee_rate, platform_fee_flat_cents: booked.driver_payout.platform_fee_flat_cents,
    });
    const f = finalCharge('taxi', booked, metered);
    expect(f.quote.driver_payout.platform_fee_cents).toBe(Math.round(metered.fare_cents * 0.1) + 50);
  });

  it('parcels use their own rule', () => {
    const q = quote(PARCEL_V1_DAY, qcRules, { service_type: 'parcel', operator_type: 'ptc', distance_m: 5_000, wait_seconds: 0, platform_fee_rate: 0.2 });
    expect(q.driver_payout.platform_fee_cents).toBe(Math.round(q.fare_cents * 0.2));
  });

  it('validates rules', () => {
    expect(validFeeRule({ rate: 0.1, flat_cents: 0 })).toBe(true);
    expect(validFeeRule({ rate: 1, flat_cents: 0 })).toBe(false);
    expect(validFeeRule({ rate: 0.1, flat_cents: -1 })).toBe(false);
    expect(validFeeRule({ rate: 0.1, flat_cents: 1.5 })).toBe(false);
  });
});

describe('branding', () => {
  it('TransPo is the default brand, with no "powered by" line', () => {
    const m = defaultMarket(0.15);
    expect(m.brand).toEqual(TRANSPO_BRAND);
    expect(m.platform_fee.taxi.rate).toBe(0.15);
    expect(poweredByLine(m.brand, 'fr')).toBeNull();
  });
  it('an operator brand says "Powered by TransPo" in both languages', () => {
    const b = { ...TRANSPO_BRAND, name: 'Pro Taxi', powered_by: true };
    expect(poweredByLine(b, 'fr')).toBe('Propulsé par TransPo');
    expect(poweredByLine(b, 'en')).toBe('Powered by TransPo');
  });
});

describe('express parcels', () => {
  it('adds the market percentage of the pre-tax price, taxed on top, and none at 0 %', async () => {
    const { expressSurcharge, defaultMarket, presets, quote, mergeTaxRules } = await import('../src/index');
    const ex = expressSurcharge(defaultMarket())!;
    expect(ex).toMatchObject({ code: 'PARCEL_EXPRESS', rate: 0.3, applies_when: 'parcel_express', taxable: true });
    expect(expressSurcharge({ parcel: { express_rate: 0 } })).toBeNull();
    const tariff = { ...presets.PARCEL_DAY, surcharges: [ex] };
    const base = { service_type: 'parcel' as const, operator_type: 'ptc' as const, distance_m: 10_000, wait_seconds: 0 };
    const plain = quote(tariff, mergeTaxRules([presets.QC_TAX]), base);
    const fast = quote(tariff, mergeTaxRules([presets.QC_TAX]), { ...base, conditions: ['parcel_express'] });
    expect(plain.surcharges).toEqual([]);
    expect(fast.surcharges[0]!.amount_cents).toBe(Math.round(plain.fare_cents * 0.3));
    expect(fast.subtotal_cents).toBe(plain.subtotal_cents + fast.surcharges[0]!.amount_cents);
    expect(fast.tax_total_cents).toBeGreaterThan(plain.tax_total_cents);
  });
});
