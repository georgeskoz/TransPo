import { describe, expect, it } from 'vitest';
import { backOutTax, quote, roundCents, selectTariff, mergeTaxRules, inWindow } from '../src/index';
import {
  CTQ_DAY, CTQ_NIGHT, OTTAWA_TAXI, OTTAWA_TAXI_INCREMENT, PARCEL_V1_DAY, PARCEL_V1_NIGHT,
  QC_TAX, ON_TAX, OTTAWA_TAX,
} from '../src/presets';

// The spec's worked example: 10 km, 4 min wait, daytime, 15% tip, 15% platform fee.
const SPEC_TRIP = { distance_m: 10_000, wait_seconds: 240, tip_rate: 0.15, platform_fee_rate: 0.15 } as const;

describe('rounding helpers', () => {
  it('rounds half away from zero', () => {
    expect(roundCents(4.5)).toBe(5);
    expect(roundCents(4.4999)).toBe(4);
    expect(roundCents(0.09 * 50)).toBe(5); // 4.5 with float noise
  });

  it('backs tax out so parts add back to the gross exactly', () => {
    for (const gross of [1, 99, 105, 2768, 12345, 99999]) {
      const { preTax, taxes } = backOutTax(gross, QC_TAX.components);
      expect(preTax + [...taxes.values()].reduce((a, b) => a + b, 0)).toBe(gross);
    }
  });
});

describe('Gatineau taxi (CTQ, tax-included meter)', () => {
  const q = quote(CTQ_DAY, QC_TAX, { service_type: 'taxi', operator_type: 'taxi', ...SPEC_TRIP });

  it('meter shows the CTQ tax-included amount: 4.10 + 10 x 2.05 + 4 x 0.77 = 27.68', () => {
    expect(q.meter_display_cents).toBe(2768);
  });

  it('backs out the pre-tax fare and adds the $0.90 redevance with GST/QST on it', () => {
    expect(q.fare_cents).toBe(2408);
    expect(q.fees).toEqual([expect.objectContaining({ code: 'QC_REDEVANCE', amount_cents: 90 })]);
    expect(q.taxes.find((t) => t.code === 'GST')?.amount_cents).toBe(120 + 5);
    expect(q.taxes.find((t) => t.code === 'QST')?.amount_cents).toBe(240 + 9);
    expect(q.total_before_tip_cents).toBe(2768 + 90 + 14);
  });

  it('total with 15% tip on the pre-tax fare is $32.33 (spec said $32.32; 1 cent rounding)', () => {
    expect(q.tip_cents).toBe(361);
    expect(q.total_cents).toBe(3233);
  });

  it('platform fee comes out of the driver side, not the rider total', () => {
    expect(q.driver_payout.platform_fee_cents).toBe(361);
    expect(q.driver_payout.net_to_driver_cents).toBe(2408 + 361 - 361);
  });

  it('night tariff applies from 23:00 local', () => {
    const t = selectTariff([[], [CTQ_DAY, CTQ_NIGHT]], 'taxi', new Date('2026-12-08T04:30:00Z'), 'America/Toronto'); // 23:30 EST
    expect(t.id).toBe('ctq-taxi-night');
    const d = selectTariff([[], [CTQ_DAY, CTQ_NIGHT]], 'taxi', new Date('2026-12-07T15:00:00Z'), 'America/Toronto'); // 10:00 EST
    expect(d.id).toBe('ctq-taxi-day');
  });
});

describe('Ottawa taxi (By-law 2016-272, HST on top)', () => {
  const taxRules = mergeTaxRules([OTTAWA_TAX, ON_TAX]);

  it('reproduces the spec total of $34.38 for a licensed taxicab', () => {
    const q = quote(OTTAWA_TAXI, taxRules, { service_type: 'taxi', operator_type: 'taxi', ...SPEC_TRIP });
    expect(q.fare_cents).toBe(2686);
    expect(q.taxes).toEqual([expect.objectContaining({ code: 'HST', amount_cents: 349 })]);
    expect(q.tip_cents).toBe(403);
    expect(q.total_cents).toBe(3438);
    expect(q.fees).toHaveLength(0);
  });

  it('adds the PTC accessibility fee only for app (PTC) trips', () => {
    const q = quote(OTTAWA_TAXI, taxRules, { service_type: 'taxi', operator_type: 'ptc', ...SPEC_TRIP });
    expect(q.fees.map((f) => f.code)).toEqual(['OTT_PTC_ACCESSIBILITY']);
    expect(q.total_cents).toBe(3448);
  });

  it('charges the YOW pickup fee with HST only on airport pickups', () => {
    const q = quote(OTTAWA_TAXI, taxRules, { service_type: 'taxi', operator_type: 'taxi', ...SPEC_TRIP, conditions: ['airport_pickup'] });
    expect(q.surcharges).toEqual([expect.objectContaining({ code: 'YOW_PICKUP', amount_cents: 556 })]);
    expect(q.tax_total_cents).toBe(421); // 13% of 26.86 + 5.56
  });

  it('increment meter (18c per started 86 m) charges 117 increments for 10 km', () => {
    const q = quote(OTTAWA_TAXI_INCREMENT, taxRules, { service_type: 'taxi', operator_type: 'taxi', distance_m: 10_000, wait_seconds: 240 });
    expect(q.fare_cents).toBe(380 + 117 * 18 + 216);
  });
});

describe('Parcel delivery', () => {
  it('never charges passenger-only fees like the QC redevance', () => {
    const q = quote(PARCEL_V1_DAY, QC_TAX, { service_type: 'parcel', operator_type: 'ptc', distance_m: 10_000, wait_seconds: 240 });
    expect(q.fees).toHaveLength(0);
    expect(q.fare_cents).toBe(450 + 1450 + 140);
  });

  it('applies the 1.10x night multiplier', () => {
    const q = quote(PARCEL_V1_NIGHT, QC_TAX, { service_type: 'parcel', operator_type: 'ptc', distance_m: 10_000, wait_seconds: 240 });
    expect(q.fare_cents).toBe(2244);
    expect(q.taxes.map((t) => t.amount_cents)).toEqual([112, 224]);
  });

  it('rejects a tariff for the wrong service', () => {
    expect(() => quote(PARCEL_V1_DAY, QC_TAX, { service_type: 'taxi', operator_type: 'taxi', distance_m: 1, wait_seconds: 0 })).toThrow();
  });
});

describe('surge and minimum fare', () => {
  it('clamps surge to the tariff cap (regulated meters have cap 1.0)', () => {
    const q = quote(CTQ_DAY, QC_TAX, { service_type: 'taxi', operator_type: 'taxi', distance_m: 10_000, wait_seconds: 240, surge_multiplier: 2 });
    expect(q.meter_display_cents).toBe(2768);
  });

  it('enforces the minimum fare', () => {
    const q = quote({ ...PARCEL_V1_DAY, min_fare_cents: 800 }, ON_TAX, { service_type: 'parcel', operator_type: 'ptc', distance_m: 100, wait_seconds: 0 });
    expect(q.fare_cents).toBe(800);
  });
});

describe('time windows', () => {
  it('handles windows that wrap midnight', () => {
    expect(inWindow('23:30', '23:00', '04:59')).toBe(true);
    expect(inWindow('03:00', '23:00', '04:59')).toBe(true);
    expect(inWindow('05:00', '23:00', '04:59')).toBe(false);
  });
});
