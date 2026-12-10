import type { ServiceType } from './types';

/**
 * Limits on what staff can type in the admin portal (Paramètres). They catch typos (25 instead of
 * 0.25, a $410 base fare instead of $4.10) and keep the rules Mr. Kozah set: taxis never get
 * dynamic pricing. The same checks run in the portal (as the admin types) and in the API.
 */
export interface TariffEdit {
  base_fare_cents: number;
  per_km_cents: number;
  per_min_wait_cents: number;
  min_fare_cents: number;
  /** Fixed multiplier for the period (e.g. parcel night x1.10). */
  multiplier: number;
  /** Highest demand multiplier. Taxis: always 1.0 (no dynamic pricing). */
  max_surge_multiplier: number;
}

export const TARIFF_LIMITS = {
  base_fare_cents: { min: 0, max: 5_000 },
  per_km_cents: { min: 0, max: 1_000 },
  per_min_wait_cents: { min: 0, max: 500 },
  min_fare_cents: { min: 0, max: 10_000 },
  multiplier: { min: 0.5, max: 3 },
  max_surge_multiplier: { min: 1, max: 3 },
} as const;

const MSG = {
  fr: {
    invalid: (l: string) => `${l} : nombre invalide.`,
    range: (l: string, a: number, b: number) => `${l} : entre ${a} et ${b}.`,
    fields: {
      base_fare_cents: 'Prise en charge (cents)', per_km_cents: 'Prix par km (cents)', per_min_wait_cents: 'Attente par minute (cents)',
      min_fare_cents: 'Prix minimum (cents)', multiplier: 'Multiplicateur de la période', max_surge_multiplier: 'Multiplicateur de demande maximum',
    },
    taxiSurge: 'Taxi : pas de tarification dynamique, le multiplicateur de demande reste 1,0.',
    taxiMultiplier: 'Taxi : le multiplicateur de la période reste 1,0 (tarif du compteur).',
    name: 'Nom : 1 à 40 caractères.', tagline: 'Slogan : 80 caractères au plus.', logo: 'Logo : une adresse https://', color: 'Couleur : format #RRGGBB.',
  },
  en: {
    invalid: (l: string) => `${l}: invalid number.`,
    range: (l: string, a: number, b: number) => `${l}: between ${a} and ${b}.`,
    fields: {
      base_fare_cents: 'Base fare (cents)', per_km_cents: 'Price per km (cents)', per_min_wait_cents: 'Waiting per minute (cents)',
      min_fare_cents: 'Minimum price (cents)', multiplier: 'Period multiplier', max_surge_multiplier: 'Maximum demand multiplier',
    },
    taxiSurge: 'Taxi: no dynamic pricing, the demand multiplier stays 1.0.',
    taxiMultiplier: 'Taxi: the period multiplier stays 1.0 (meter tariff).',
    name: 'Name: 1 to 40 characters.', tagline: 'Slogan: 80 characters at most.', logo: 'Logo: an https:// address', color: 'Colour: #RRGGBB format.',
  },
};
/** Settings messages in both languages, for the coverage test. */
export const SETTINGS_MESSAGES = MSG;

/** Problems with a tariff edit, in the portal's language (French by default). Empty = fine. */
export function tariffEditErrors(serviceType: ServiceType, t: TariffEdit, locale: 'fr' | 'en' = 'fr'): string[] {
  const m = MSG[locale];
  const out: string[] = [];
  for (const k of Object.keys(TARIFF_LIMITS) as (keyof TariffEdit)[]) {
    const v = t[k];
    const lim = TARIFF_LIMITS[k];
    const integer = k === 'base_fare_cents' || k === 'min_fare_cents';
    if (!Number.isFinite(v) || (integer && !Number.isInteger(v))) out.push(m.invalid(m.fields[k]));
    else if (v < lim.min || v > lim.max) out.push(m.range(m.fields[k], lim.min, lim.max));
  }
  if (serviceType === 'taxi' && t.max_surge_multiplier !== 1) out.push(m.taxiSurge);
  if (serviceType === 'taxi' && t.multiplier !== 1) out.push(m.taxiMultiplier);
  return out;
}

/** Brand fields shown to riders. */
export function brandErrors(
  b: { name: string; tagline_fr: string | null; tagline_en: string | null; logo_url: string | null; color: string | null },
  locale: 'fr' | 'en' = 'fr',
): string[] {
  const m = MSG[locale];
  const out: string[] = [];
  if (!b.name?.trim() || b.name.trim().length > 40) out.push(m.name);
  if ((b.tagline_fr?.length ?? 0) > 80 || (b.tagline_en?.length ?? 0) > 80) out.push(m.tagline);
  if (b.logo_url && !/^https:\/\/\S+$/.test(b.logo_url)) out.push(m.logo);
  if (b.color && !/^#[0-9A-Fa-f]{6}$/.test(b.color)) out.push(m.color);
  return out;
}
