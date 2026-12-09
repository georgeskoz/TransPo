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

/** Problems with a tariff edit, in French for the portal. Empty = fine. */
export function tariffEditErrors(serviceType: ServiceType, t: TariffEdit): string[] {
  const out: string[] = [];
  const check = (k: keyof TariffEdit, label: string, integer: boolean) => {
    const v = t[k];
    const lim = TARIFF_LIMITS[k];
    if (!Number.isFinite(v) || (integer && !Number.isInteger(v))) out.push(`${label} : nombre invalide.`);
    else if (v < lim.min || v > lim.max) out.push(`${label} : entre ${lim.min} et ${lim.max}.`);
  };
  check('base_fare_cents', 'Prise en charge (cents)', true);
  check('per_km_cents', 'Prix par km (cents)', false);
  check('per_min_wait_cents', 'Attente par minute (cents)', false);
  check('min_fare_cents', 'Prix minimum (cents)', true);
  check('multiplier', 'Multiplicateur de la période', false);
  check('max_surge_multiplier', 'Multiplicateur de demande maximum', false);
  if (serviceType === 'taxi' && t.max_surge_multiplier !== 1) out.push('Taxi : pas de tarification dynamique, le multiplicateur de demande reste 1,0.');
  if (serviceType === 'taxi' && t.multiplier !== 1) out.push('Taxi : le multiplicateur de la période reste 1,0 (tarif du compteur).');
  return out;
}

/** Brand fields shown to riders. */
export function brandErrors(b: { name: string; tagline_fr: string | null; tagline_en: string | null; logo_url: string | null; color: string | null }): string[] {
  const out: string[] = [];
  if (!b.name?.trim() || b.name.trim().length > 40) out.push('Nom : 1 à 40 caractères.');
  if ((b.tagline_fr?.length ?? 0) > 80 || (b.tagline_en?.length ?? 0) > 80) out.push('Slogan : 80 caractères au plus.');
  if (b.logo_url && !/^https:\/\/\S+$/.test(b.logo_url)) out.push('Logo : une adresse https://');
  if (b.color && !/^#[0-9A-Fa-f]{6}$/.test(b.color)) out.push('Couleur : format #RRGGBB.');
  return out;
}
