import { describe, expect, it } from 'vitest';
import { EXAMPLE_PARCEL_SURCHARGES, demandSurge, parcelTier, quote } from '../src/index';
import { ON_TAX, OTTAWA_TAXI, PARCEL_DAY, PARCEL_NIGHT, QC_TAX } from '../src/presets';

describe('parcel tiers', () => {
  it('keeps the chosen size when the weight fits it', () => {
    expect(parcelTier({ size: 'small', weight_kg: 2 })).toEqual({ tier: 'small', heavy: false, upgraded: false, conditions: [] });
    expect(parcelTier({ size: 'large', weight_kg: 1 }).tier).toBe('large');
  });

  it('moves a heavy small box up to the tier its weight needs', () => {
    expect(parcelTier({ size: 'small', weight_kg: 12 })).toMatchObject({ tier: 'medium', upgraded: true, conditions: ['parcel_medium'] });
    expect(parcelTier({ size: 'medium', weight_kg: 15.01 })).toMatchObject({ tier: 'large', upgraded: true });
    expect(parcelTier({ size: 'small', weight_kg: 5 }).tier).toBe('small'); // the limit is inclusive
  });

  it('marks parcels over 30 kg heavy and adds express', () => {
    expect(parcelTier({ size: 'large', weight_kg: 40, is_express: true }).conditions)
      .toEqual(['parcel_large', 'parcel_heavy', 'parcel_express']);
  });

  it('refuses weights outside 0-50 kg', () => {
    expect(() => parcelTier({ size: 'small', weight_kg: 0 })).toThrow(RangeError);
    expect(() => parcelTier({ size: 'large', weight_kg: 51 })).toThrow(RangeError);
  });

  it('can price tiers through tariff surcharges, with tax on top', () => {
    const base = { service_type: 'parcel', operator_type: 'ptc', distance_m: 5_000, wait_seconds: 0 } as const;
    const tiered = { ...PARCEL_DAY, surcharges: EXAMPLE_PARCEL_SURCHARGES };
    const small = quote(tiered, ON_TAX, { ...base, conditions: parcelTier({ size: 'small', weight_kg: 1 }).conditions });
    const large = quote(tiered, ON_TAX, { ...base, conditions: parcelTier({ size: 'small', weight_kg: 20, is_express: true }).conditions });
    expect(small.surcharges).toEqual([]);
    expect(large.surcharges.map((s) => s.code)).toEqual(['PARCEL_LARGE', 'PARCEL_EXPRESS']);
    expect(large.subtotal_cents - small.subtotal_cents).toBe(700 + 600);
    expect(large.tax_total_cents - small.tax_total_cents).toBe(169); // 13% HST on $13.00
  });
});

describe('launch parcel price: $4.50 minimum, then $1 per additional km', () => {
  const at = (km: number, over: object = {}) => quote(PARCEL_DAY, ON_TAX, { service_type: 'parcel', operator_type: 'ptc', distance_m: km * 1000, wait_seconds: 0, ...over });

  it('charges $4.50 up to the first km', () => {
    expect(at(0.3).fare_cents).toBe(450);
    expect(at(1).fare_cents).toBe(450);
  });

  it('adds $1.00 for each km after the first', () => {
    expect(at(2).fare_cents).toBe(550);
    expect(at(5).fare_cents).toBe(850);
    expect(at(10).fare_cents).toBe(1350);
    expect(at(2.5).fare_cents).toBe(600); // pro rata within a km
  });

  it('costs the same day and night, whatever the size, waiting or express', () => {
    const big = at(5, { wait_seconds: 600, conditions: parcelTier({ size: 'large', weight_kg: 40, is_express: true }).conditions });
    expect(big.fare_cents).toBe(850);
    expect(big.surcharges).toEqual([]);
    expect(quote(PARCEL_NIGHT, ON_TAX, { service_type: 'parcel', operator_type: 'ptc', distance_m: 5_000, wait_seconds: 0 }).fare_cents).toBe(850);
  });

  it('adds sales tax on top and surges with demand up to 2x', () => {
    expect(at(5).total_cents).toBe(850 + 111); // 13% HST
    expect(at(5, { surge_multiplier: 1.5 }).fare_cents).toBe(1275);
    expect(at(0.5, { surge_multiplier: 1.5 }).fare_cents).toBe(675); // the $4.50 minimum surges too
    expect(at(5, { surge_multiplier: 3 }).fare_cents).toBe(1700);
  });
});

describe('demand-based delivery pricing', () => {
  it('stays at 1.0 while couriers keep up', () => {
    expect(demandSurge({ open_requests: 0, available_couriers: 0 })).toBe(1);
    expect(demandSurge({ open_requests: 3, available_couriers: 5 })).toBe(1);
  });

  it('rises in 0.1 steps with waiting requests per free courier, up to 2.0', () => {
    expect(demandSurge({ open_requests: 5, available_couriers: 1 })).toBe(1.3); // ratio 3
    expect(demandSurge({ open_requests: 3, available_couriers: 0 })).toBe(1.6); // ratio 4
    expect(demandSurge({ open_requests: 50, available_couriers: 0 })).toBe(2);
  });

  it('applies to parcels, capped by the tariff', () => {
    const q = quote(PARCEL_DAY, QC_TAX, { service_type: 'parcel', operator_type: 'ptc', distance_m: 5_000, wait_seconds: 0, surge_multiplier: 1.5 });
    const flat = quote(PARCEL_DAY, QC_TAX, { service_type: 'parcel', operator_type: 'ptc', distance_m: 5_000, wait_seconds: 0 });
    expect(q.surge_multiplier).toBe(1.5);
    expect(q.fare_cents).toBe(Math.round(flat.fare_cents * 1.5));
    expect(quote(PARCEL_DAY, QC_TAX, { service_type: 'parcel', operator_type: 'ptc', distance_m: 5_000, wait_seconds: 0, surge_multiplier: 3 }).surge_multiplier).toBe(2);
  });

  it('never surges a taxi, even if a tariff were misconfigured to allow it', () => {
    const q = quote({ ...OTTAWA_TAXI, max_surge_multiplier: 3 }, ON_TAX, { service_type: 'taxi', operator_type: 'ptc', distance_m: 5_000, wait_seconds: 0, surge_multiplier: 2 });
    expect(q.surge_multiplier).toBe(1);
    expect(q.fare_cents).toBe(quote(OTTAWA_TAXI, ON_TAX, { service_type: 'taxi', operator_type: 'ptc', distance_m: 5_000, wait_seconds: 0 }).fare_cents);
  });
});
