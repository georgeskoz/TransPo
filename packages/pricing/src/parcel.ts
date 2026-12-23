import type { Surcharge } from './types';

/**
 * Parcel size and weight tiers.
 *
 * The sender picks a size; the weight can push the parcel up a tier (a "small" box of 12 kg is
 * priced and dispatched as medium). Each tier above small turns on a surcharge of the parcel
 * tariff through a condition key, so the amounts live in the versioned tariff table and can be
 * changed from the Admin Portal without a release.
 */
export type ParcelSize = 'small' | 'medium' | 'large';

export interface ParcelSpec {
  size: ParcelSize;
  weight_kg: number;
  is_express?: boolean;
}

/** Upper weight for each tier, inclusive. Above `large` a parcel is "heavy" (up to MAX_PARCEL_KG). */
export const TIER_MAX_KG: Record<ParcelSize, number> = { small: 5, medium: 15, large: 30 };
export const MAX_PARCEL_KG = 50;
const ORDER: ParcelSize[] = ['small', 'medium', 'large'];

/** Condition keys that tariff surcharges use (`applies_when`). */
export const PARCEL_CONDITIONS = {
  medium: 'parcel_medium',
  large: 'parcel_large',
  heavy: 'parcel_heavy',
  express: 'parcel_express',
} as const;

export interface ParcelTier {
  /** Tier used for price and vehicle capacity: the larger of the chosen size and the weight's tier. */
  tier: ParcelSize;
  /** Over the large tier's weight: needs two hands and a car, never a bike. */
  heavy: boolean;
  /** True when the weight moved the parcel to a bigger tier than the sender picked. */
  upgraded: boolean;
  /** Condition keys to pass to quote(). */
  conditions: string[];
}

export function parcelTier(p: ParcelSpec): ParcelTier {
  if (!(p.weight_kg > 0) || p.weight_kg > MAX_PARCEL_KG) throw new RangeError(`weight_kg must be in (0, ${MAX_PARCEL_KG}]`);
  const byWeight = ORDER.find((t) => p.weight_kg <= TIER_MAX_KG[t]) ?? 'large';
  const tier = ORDER[Math.max(ORDER.indexOf(p.size), ORDER.indexOf(byWeight))]!;
  const heavy = p.weight_kg > TIER_MAX_KG.large;
  const conditions: string[] = [];
  if (tier === 'medium') conditions.push(PARCEL_CONDITIONS.medium);
  if (tier === 'large') conditions.push(PARCEL_CONDITIONS.large);
  if (heavy) conditions.push(PARCEL_CONDITIONS.heavy);
  if (p.is_express) conditions.push(PARCEL_CONDITIONS.express);
  return { tier, heavy, upgraded: tier !== p.size, conditions };
}

/** Room one box takes in a vehicle, by size (car 6, van 10, bike 2). */
export const SIZE_UNITS: Record<ParcelSize, number> = { small: 1, medium: 2, large: 4 };
/** The largest vehicle's room: one delivery can't need more. */
export const MAX_PARCEL_UNITS = 10;

/** Most boxes of one size in a single delivery. */
export const maxBoxes = (size: ParcelSize) => Math.floor(MAX_PARCEL_UNITS / SIZE_UNITS[size]);

/** Room a delivery takes: its boxes, or its weight tier when that is more (one heavy small box counts as large). */
export function parcelUnits(p: { size: ParcelSize; tier: ParcelSize; boxes?: number | null }): number {
  return Math.max(SIZE_UNITS[p.tier], SIZE_UNITS[p.size] * (p.boxes ?? 1));
}

/**
 * Optional tier surcharges. The launch tariff (v2) charges none: price is by distance only.
 * To charge by size later, add these to the parcel tariff's `surcharges` from the Admin Portal.
 */
export const EXAMPLE_PARCEL_SURCHARGES: Surcharge[] = [
  { code: 'PARCEL_MEDIUM', label: 'Medium parcel', amount_cents: 300, applies_when: PARCEL_CONDITIONS.medium, taxable: true },
  { code: 'PARCEL_LARGE', label: 'Large parcel', amount_cents: 700, applies_when: PARCEL_CONDITIONS.large, taxable: true },
  { code: 'PARCEL_HEAVY', label: 'Heavy parcel (over 30 kg)', amount_cents: 1000, applies_when: PARCEL_CONDITIONS.heavy, taxable: true },
  { code: 'PARCEL_EXPRESS', label: 'Express (direct, no other stops)', amount_cents: 600, applies_when: PARCEL_CONDITIONS.express, taxable: true },
];

// ----------------------------------------------------------------------------- demand pricing

/** Parcel demand near the pickup right now. */
export interface DemandSnapshot {
  /** Parcel requests near the pickup still waiting for a courier (not counting this one). */
  open_requests: number;
  /** Couriers online near the pickup with room for another parcel. */
  available_couriers: number;
}

export interface SurgeConfig {
  /** Demand/supply ratio at which prices start to rise. */
  threshold: number;
  /** Multiplier added per unit of ratio above the threshold. */
  slope: number;
  /** Multipliers are rounded down to this step so prices don't flicker. */
  step: number;
  /** Hard cap. The tariff's max_surge_multiplier caps it again in quote(). */
  max: number;
}

export const DEFAULT_SURGE: SurgeConfig = { threshold: 1.5, slope: 0.25, step: 0.1, max: 2 };

/**
 * Demand-based multiplier for deliveries. Couriers may surge; taxis never do (quote() also
 * forces taxis to 1.0). Ratio = (waiting requests + this one) / (free couriers + 1).
 */
export function demandSurge(d: DemandSnapshot, cfg: SurgeConfig = DEFAULT_SURGE): number {
  const ratio = (Math.max(0, d.open_requests) + 1) / (Math.max(0, d.available_couriers) + 1);
  if (ratio <= cfg.threshold) return 1;
  const raw = 1 + (ratio - cfg.threshold) * cfg.slope;
  const stepped = Math.floor(raw / cfg.step + 1e-9) * cfg.step;
  return Math.round(Math.min(Math.max(stepped, 1), cfg.max) * 100) / 100;
}
