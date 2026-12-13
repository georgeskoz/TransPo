/**
 * Daily vehicle inspection (Pro Taxi): the checklist a taxi driver ticks before going online, and the
 * certificate text the driver signs. The wording is Mr. Kozah's (2026-12-13), translated to French; it has
 * NOT been checked by a lawyer or by Pro Taxi, and nothing here says that it meets the Act. Any change to
 * the wording or the items must bump INSPECTION_TEXT_VERSION, because every certification stores the
 * version and the exact text the driver signed.
 */
export type InspectionLocale = 'fr' | 'en';
export type InspectionItemStatus = 'ok' | 'defect' | 'na';

export const INSPECTION_TEXT_VERSION = 'v1';

export type InspectionItemCode =
  | 'brake_fluid' | 'hand_brake' | 'lights' | 'tires' | 'wipers' | 'horn' | 'mirrors'
  | 'dome_light' | 'ev_battery' | 'adapted_equipment';

/** Which vehicles an item applies to: every taxi, electric cars only, or adapted cars only. */
export type InspectionItemScope = 'all' | 'electric' | 'adapted';

export interface InspectionItem {
  code: InspectionItemCode;
  scope: InspectionItemScope;
  label: Record<InspectionLocale, string>;
}

/** In the order of the certificate. */
export const INSPECTION_ITEMS: InspectionItem[] = [
  { code: 'brake_fluid', scope: 'all', label: { fr: 'Niveau du liquide de frein', en: 'Brake fluid level' } },
  { code: 'hand_brake', scope: 'all', label: { fr: 'Frein de stationnement (frein à main)', en: 'Hand brake' } },
  { code: 'lights', scope: 'all', label: { fr: 'Phares et feux', en: 'Headlights and lights' } },
  { code: 'tires', scope: 'all', label: { fr: 'Pneus et valves', en: 'Tires and tire valves' } },
  { code: 'wipers', scope: 'all', label: { fr: 'Essuie-glaces et liquide lave-glace', en: 'Windshield wipers and washer fluid' } },
  { code: 'horn', scope: 'all', label: { fr: 'Klaxon', en: 'Horn' } },
  { code: 'mirrors', scope: 'all', label: { fr: 'Rétroviseurs', en: 'Rear view mirrors' } },
  { code: 'dome_light', scope: 'all', label: { fr: 'Lanternon de taxi', en: 'Dome light for taxi' } },
  { code: 'ev_battery', scope: 'electric', label: { fr: 'État de charge de la batterie (véhicule électrique)', en: 'Battery charge state (electric vehicle)' } },
  { code: 'adapted_equipment', scope: 'adapted', label: { fr: 'Rampe, plateforme élévatrice et ancrages (véhicule adapté)', en: 'Ramp, platform lift and anchorages (adapted vehicle)' } },
];

/** The vehicle facts that decide which items apply (from the vehicle register). */
export interface InspectionVehicle {
  engine_type: string | null;
  category: string | null;
}

export function itemApplies(item: InspectionItem, v: InspectionVehicle): boolean {
  if (item.scope === 'electric') return v.engine_type === 'electric';
  if (item.scope === 'adapted') return v.category === 'adapted' || v.category === 'accessible';
  return true;
}

export function applicableItems(v: InspectionVehicle): InspectionItem[] {
  return INSPECTION_ITEMS.filter((i) => itemApplies(i, v));
}

export interface CertificateFacts {
  /** The taxi company the driver works under, e.g. "Pro Taxi". */
  operator: string;
  driverName: string;
  /** Already written out for the locale, e.g. "13 décembre 2026" / "December 13, 2026". */
  date: string;
  plate: string;
  /** Status per applicable item; items left out count as not applicable. */
  items: Partial<Record<InspectionItemCode, InspectionItemStatus>>;
}

const list = (labels: string[], locale: InspectionLocale) =>
  labels.length <= 1 ? labels.join('') : `${labels.slice(0, -1).join(', ')}${locale === 'fr' ? ' et ' : ' and '}${labels[labels.length - 1]}`;

/**
 * The text the driver signs. With no defects: the certificate. With defects: the same opening, then the
 * defects found and the items found without defects (a defect report, not a certificate).
 */
export function certificateText(locale: InspectionLocale, f: CertificateFacts): string {
  const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
  const pick = (st: InspectionItemStatus) => INSPECTION_ITEMS.filter((i) => f.items[i.code] === st).map((i) => lower(i.label[locale]));
  const ok = pick('ok');
  const bad = pick('defect');
  const na = pick('na');
  if (locale === 'fr') {
    const head = `${f.operator}. Je, ${f.driverName}, certifie avoir effectué une vérification de base du véhicule que j’utiliserai pour offrir des courses sur la plateforme TransPo, conformément à l’article 55 de la Loi. `
      + `Je certifie précisément que le ${f.date}, j’ai inspecté le véhicule actif de mon compte ${f.operator}, plaque no ${f.plate}, `;
    const tail = na.length ? ` Sans objet pour ce véhicule : ${list(na, 'fr')}.` : '';
    if (!bad.length) return `${head}et que je n’ai constaté aucune défectuosité aux éléments suivants : ${list(ok, 'fr')}.${tail}`;
    return `${head}et que j’ai constaté une ou des défectuosités aux éléments suivants : ${list(bad, 'fr')}.`
      + (ok.length ? ` Aucune défectuosité constatée aux éléments suivants : ${list(ok, 'fr')}.` : '') + tail;
  }
  const head = `${f.operator}. I, ${f.driverName}, certify that I performed a basic inspection of the vehicle I will be using to provide trips on the TransPo platform, pursuant to section 55 of the Act. `
    + `I specifically certify that on ${f.date}, I inspected the active vehicle on my ${f.operator} account with plate # ${f.plate} `;
  const tail = na.length ? ` Not applicable to this vehicle: ${list(na, 'en')}.` : '';
  if (!bad.length) return `${head}and found no defects to the following: ${list(ok, 'en')}.${tail}`;
  return `${head}and found one or more defects to the following: ${list(bad, 'en')}.`
    + (ok.length ? ` No defects found to the following: ${list(ok, 'en')}.` : '') + tail;
}

/** "13 décembre 2026" / "December 13, 2026", in Gatineau's time zone. */
export function inspectionDate(at: Date, locale: InspectionLocale): string {
  return new Intl.DateTimeFormat(locale === 'fr' ? 'fr-CA' : 'en-CA', { timeZone: 'America/Toronto', day: 'numeric', month: 'long', year: 'numeric' }).format(at);
}
