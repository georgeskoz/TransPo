/**
 * French and English names of the price lines (estimate, meter screen, receipt). Tariffs store one
 * label per fee or surcharge, in whatever language staff typed it; screens show these names instead.
 * Every fee, surcharge and tax code in the presets and seeds must be here: the i18n coverage test
 * (packages/client/test/i18n-coverage.test.ts) fails otherwise. A code added later in the portal
 * without a name here falls back to its tariff label.
 */
export const LINE_LABELS: Record<string, { fr: string; en: string }> = {
  FARE: { fr: 'Course', en: 'Fare' },
  FARE_TAXI: { fr: 'Course', en: 'Fare' },
  FARE_PARCEL: { fr: 'Livraison', en: 'Delivery' },
  TIP: { fr: 'Pourboire', en: 'Tip' },
  PROMO: { fr: 'Promotion', en: 'Promotion' },
  GST: { fr: 'TPS', en: 'GST' },
  QST: { fr: 'TVQ', en: 'QST' },
  HST: { fr: 'TVH', en: 'HST' },
  QC_REDEVANCE: { fr: 'Redevance – transport rémunéré de personnes', en: 'Remunerated passenger transportation dues' },
  OTT_PTC_ACCESSIBILITY: { fr: "Frais d'accessibilité (Ottawa)", en: 'Accessibility fee (Ottawa)' },
  YOW_PICKUP: { fr: "Frais de prise en charge à l'aéroport d'Ottawa", en: 'Ottawa Airport pickup fee' },
  OUT_OF_CITY_DISPATCH: { fr: 'Frais de déplacement hors ville', en: 'Out-of-city dispatch charge' },
  PARCEL_MEDIUM: { fr: 'Colis moyen', en: 'Medium parcel' },
  PARCEL_LARGE: { fr: 'Grand colis', en: 'Large parcel' },
  PARCEL_HEAVY: { fr: 'Colis lourd (plus de 30 kg)', en: 'Heavy parcel (over 30 kg)' },
  PARCEL_EXPRESS: { fr: 'Express (direct, sans autre arrêt)', en: 'Express (direct, no other stops)' },
};

/**
 * The name of a price line in `locale`. Tax lines keep their rate from the tariff label
 * ("GST 5%" -> "TPS 5%" / "GST 5%"). Unknown codes keep the tariff's own label.
 */
export function lineLabel(code: string, fallback: string, locale: 'fr' | 'en'): string {
  const l = LINE_LABELS[code];
  if (!l) return fallback;
  const rate = /\s([\d.]+)%$/.exec(fallback)?.[1];
  if (!rate) return l[locale];
  return locale === 'fr' ? `${l.fr} ${rate.replace('.', ',')}%` : `${l.en} ${rate}%`;
}
