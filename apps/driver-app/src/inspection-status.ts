import type { InspectionForm, Locale, Strings } from '@transpo/client';

/** One line on the daily inspection for the home tab and the inspection screen (null when not required). */
export function inspectionStatusText(f: InspectionForm, s: Strings, locale: Locale): { text: string; tone: 'info' | 'warn' | 'danger' } | null {
  const x = s.insp;
  const tag = locale === 'fr' ? 'fr-CA' : 'en-CA';
  const when = (iso: string) => new Date(iso).toLocaleString(tag, { weekday: 'long', hour: 'numeric', minute: '2-digit' });
  switch (f.status) {
    case 'not_required': return null;
    case 'valid': return { text: x.validUntil(when(f.latest!.valid_until!)), tone: 'info' };
    case 'no_vehicle': return { text: x.noVehicle, tone: 'warn' };
    case 'expired': return { text: x.expired, tone: 'warn' };
    case 'defect': return { text: x.defect, tone: 'danger' };
    default: return { text: x.missing, tone: 'warn' };
  }
}
