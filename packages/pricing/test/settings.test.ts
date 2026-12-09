import { describe, expect, it } from 'vitest';
import { brandErrors, defaultMarket, resolveTaxRemitter, tariffEditErrors } from '../src';

describe('GST/QST mode resolution', () => {
  const market = (remitter: 'driver' | 'agent' | 'platform' | null) => ({ tax: { remitter } });
  it('driver exception, then market setting, then the environment default', () => {
    expect(resolveTaxRemitter('platform', market('agent'), 'driver')).toBe('platform');
    expect(resolveTaxRemitter(null, market('agent'), 'driver')).toBe('agent');
    expect(resolveTaxRemitter(null, market(null), 'driver')).toBe('driver');
    expect(resolveTaxRemitter(undefined, null, 'agent')).toBe('agent');
    expect(resolveTaxRemitter('bogus', defaultMarket(), 'driver')).toBe('driver');
  });
});

describe('admin edit limits', () => {
  const ok = { base_fare_cents: 410, per_km_cents: 205, per_min_wait_cents: 77, min_fare_cents: 0, multiplier: 1, max_surge_multiplier: 1 };
  it('accepts a CTQ-like taxi tariff and a surging parcel tariff', () => {
    expect(tariffEditErrors('taxi', ok)).toEqual([]);
    expect(tariffEditErrors('parcel', { ...ok, min_fare_cents: 450, max_surge_multiplier: 2 })).toEqual([]);
  });
  it('refuses dynamic pricing for taxis and out-of-range amounts', () => {
    expect(tariffEditErrors('taxi', { ...ok, max_surge_multiplier: 1.5 }).join()).toMatch(/pas de tarification dynamique/);
    expect(tariffEditErrors('taxi', { ...ok, multiplier: 1.2 })).toHaveLength(1);
    expect(tariffEditErrors('parcel', { ...ok, base_fare_cents: 41_000 })).toHaveLength(1);
    expect(tariffEditErrors('parcel', { ...ok, base_fare_cents: 4.1 })).toHaveLength(1);
    expect(tariffEditErrors('parcel', { ...ok, max_surge_multiplier: 5 })).toHaveLength(1);
    expect(tariffEditErrors('parcel', { ...ok, per_km_cents: Number.NaN })).toHaveLength(1);
  });
  it('checks the brand', () => {
    const b = { name: 'Pro Taxi', tagline_fr: null, tagline_en: null, logo_url: null, color: '#F2B705' };
    expect(brandErrors(b)).toEqual([]);
    expect(brandErrors({ ...b, name: ' ' })).toHaveLength(1);
    expect(brandErrors({ ...b, color: 'yellow', logo_url: 'http://x' })).toHaveLength(2);
  });
});
