/**
 * Baseline configuration from the TransPo spec, used for seeds and tests.
 * Production values live in the database and are edited from the Admin Portal.
 *
 * Verified 2026-12-07:
 *  - CTQ tariffs (in force since 2022-09-12) are TAX-INCLUDED; the $0.90 redevance is
 *    added on top of the flag drop, plus taxes ($1.05 with taxes, as published by Québec.ca).
 *  - Revenu Québec: GST and QST are calculated on the amount payable for the ride,
 *    which includes the redevance.
 * NOT verified (confirm before launch):
 *  - Whether Ottawa By-law 2016-272 Schedule B rates already include HST.
 *  - Ottawa per-trip fees for PTCs (press reports a $0.10 accessibility fee); not for taxicabs.
 *  - Whether YOW's $5.56 taxi pickup fee is HST-inclusive.
 */
import type { TariffProfile, TaxRules } from './types';

export const QC_TAX: TaxRules = {
  components: [
    { code: 'GST', rate: 0.05 },
    { code: 'QST', rate: 0.09975 },
  ],
  fees: [
    { code: 'QC_REDEVANCE', label: 'Redevance – transport rémunéré de personnes', amount_cents: 90, with_tax_cents: 105, service_types: ['taxi'], taxable: true },
  ],
};

export const ON_TAX: TaxRules = {
  components: [{ code: 'HST', rate: 0.13 }],
  fees: [],
};

export const OTTAWA_TAX: TaxRules = {
  components: [],
  fees: [
    // Applies to PTC (app) trips only. Amount from press reports; confirm with the City.
    { code: 'OTT_PTC_ACCESSIBILITY', label: 'City of Ottawa accessibility fee', amount_cents: 10, service_types: ['taxi'], operator_types: ['ptc'], taxable: false },
  ],
};

const common = { min_fare_cents: 0, multiplier: 1, max_surge_multiplier: 1, surcharges: [] } as const;

export const CTQ_DAY: TariffProfile = {
  ...common, surcharges: [],
  id: 'ctq-taxi-day', service_type: 'taxi', period: 'day', window_start: '05:00', window_end: '22:59',
  base_fare_cents: 410, per_km_cents: 205, per_min_wait_cents: 77, taxes_included: true,
};

export const CTQ_NIGHT: TariffProfile = {
  ...common, surcharges: [],
  id: 'ctq-taxi-night', service_type: 'taxi', period: 'night', window_start: '23:00', window_end: '04:59',
  base_fare_cents: 470, per_km_cents: 235, per_min_wait_cents: 89, taxes_included: true,
};

export const OTTAWA_TAXI: TariffProfile = {
  ...common,
  id: 'ottawa-taxi', service_type: 'taxi', period: 'all_day', window_start: '00:00', window_end: '23:59',
  base_fare_cents: 380, per_km_cents: 209, per_min_wait_cents: 54, taxes_included: false,
  surcharges: [{ code: 'YOW_PICKUP', label: 'Ottawa Airport pickup fee', amount_cents: 556, applies_when: 'airport_pickup', taxable: true, taxes_included: false }],
};

/** Same tariff but using the by-law's increment meter: 18 cents per 86 m. */
export const OTTAWA_TAXI_INCREMENT: TariffProfile = {
  ...OTTAWA_TAXI, id: 'ottawa-taxi-increment', distance_increment_m: 86, distance_increment_cents: 18,
};

/**
 * Parcel tariff v1 (spec baseline), kept for history: $4.50 + $1.45/km + $0.35/min, 1.10x at night.
 */
export const PARCEL_V1_DAY: TariffProfile = {
  ...common, surcharges: [],
  id: 'parcel-v1-day', service_type: 'parcel', period: 'day', window_start: '05:00', window_end: '22:59',
  base_fare_cents: 450, per_km_cents: 145, per_min_wait_cents: 35, taxes_included: false,
};

export const PARCEL_V1_NIGHT: TariffProfile = {
  ...PARCEL_V1_DAY, id: 'parcel-v1-night', period: 'night', window_start: '23:00', window_end: '04:59', multiplier: 1.1,
};

/**
 * Parcel tariff v2, set by Georges 2026-12-09: $4.50 minimum covering the first km, then $1.00
 * per additional km, day and night, plus demand pricing up to 2.0x. No waiting, size or express
 * fees. Base $3.50 + $1.00/km with a $4.50 floor gives exactly that price.
 */
export const PARCEL_DAY: TariffProfile = {
  ...common, surcharges: [], max_surge_multiplier: 2,
  id: 'parcel-day', service_type: 'parcel', period: 'day', window_start: '05:00', window_end: '22:59',
  base_fare_cents: 350, per_km_cents: 100, per_min_wait_cents: 0, min_fare_cents: 450, taxes_included: false,
};

export const PARCEL_NIGHT: TariffProfile = {
  ...PARCEL_DAY, id: 'parcel-night', period: 'night', window_start: '23:00', window_end: '04:59',
};
