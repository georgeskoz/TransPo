export type Locale = 'fr' | 'en';

export function money(cents: number, locale: Locale = 'fr'): string {
  return new Intl.NumberFormat(locale === 'fr' ? 'fr-CA' : 'en-CA', { style: 'currency', currency: 'CAD' }).format(cents / 100);
}

export function km(meters: number, locale: Locale = 'fr'): string {
  return `${new Intl.NumberFormat(locale === 'fr' ? 'fr-CA' : 'en-CA', { maximumFractionDigits: 1 }).format(meters / 1000)} km`;
}

export function minutes(seconds: number): string {
  return `${Math.max(1, Math.round(seconds / 60))} min`;
}

/**
 * The phone's or browser's language, for people who have not chosen one yet: English when the device
 * is set to English, French for every other language (Quebec launch: French first). Works on Hermes
 * (Expo) and in browsers without extra packages.
 */
export function deviceLocale(): Locale {
  let tag = '';
  try { tag = Intl.DateTimeFormat().resolvedOptions().locale ?? ''; } catch { /* very old engine */ }
  const nav = (globalThis as { navigator?: { language?: string } }).navigator;
  if (nav?.language) tag = nav.language;
  return localeFromTag(tag);
}

/** 'en-CA', 'en_US', 'en' -> 'en'; anything else (fr-CA, es, '') -> 'fr'. */
export function localeFromTag(tag: string | null | undefined): Locale {
  return /^en\b|^en[-_]/i.test(tag ?? '') ? 'en' : 'fr';
}

/** A driver's ID (fleet / roof-light number) as shown everywhere: at least two digits, 7 -> "07". */
export function driverNumber(n: number | null | undefined): string | null {
  return n == null ? null : String(n).padStart(2, '0');
}
