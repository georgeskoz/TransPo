/**
 * Daily vehicle inspection (Pro Taxi): what the API sends the driver app and the portal, and a demo
 * version for the driver app without an API.
 */
import {
  INSPECTION_ITEMS, INSPECTION_TEXT_VERSION, applicableItems, certificateText, inspectionDate,
  type InspectionItemCode, type InspectionItemStatus,
} from '@transpo/onboarding';

export type InspectionStatus = 'not_required' | 'valid' | 'missing' | 'expired' | 'defect' | 'no_vehicle';
export type { InspectionItemCode, InspectionItemStatus };

/** One signed certification or defect report, as stored (never changed). */
export interface InspectionRecord {
  id: string;
  driver_id: string;
  vehicle_id: string;
  driver_name: string;
  plate: string;
  operator_name: string;
  result: 'passed' | 'defects';
  items: { code: InspectionItemCode; status: InspectionItemStatus }[];
  defect_note: string | null;
  text_version: string;
  locale: 'fr' | 'en';
  certificate_text: string;
  inspection_date: string;
  certified_at: string;
  valid_until: string | null;
  review_note: string | null;
  reviewed_at: string | null;
  reviewed_by_name: string | null;
}

export interface InspectionVehicleInfo {
  id: string; plate: string; make: string | null; model: string | null; model_year: number | null;
  engine_type: string | null; category: string | null;
}

/** GET /v1/drivers/me/inspection */
export interface InspectionForm {
  required: boolean;
  valid_hours: number;
  operator_name: string;
  status: InspectionStatus;
  latest: InspectionRecord | null;
  vehicle: InspectionVehicleInfo | null;
  driver_name: string | null;
  text_version: string;
  /** Today, written out: "13 décembre 2026" / "December 13, 2026". */
  date: { fr: string; en: string };
  items: { code: InspectionItemCode; label: { fr: string; en: string }; applies: boolean }[];
  /** The certificate as it reads when nothing is wrong (null without a car on file). */
  certificate: { fr: string; en: string } | null;
}

export interface InspectionSubmission {
  items: Partial<Record<InspectionItemCode, 'ok' | 'defect'>>;
  defect_note?: string;
  locale: 'fr' | 'en';
  text_version: string;
  certify: true;
}

export interface InspectionSigned { id: string; result: 'passed' | 'defects'; certified_at: string; valid_until: string | null; certificate_text: string }

/** GET /v1/admin/inspections */
export interface AdminInspectionList {
  blocked: {
    driver_id: string; full_name: string | null; phone: string | null; active_mode: string; plate: string | null;
    latest_id: string | null; latest_result: 'passed' | 'defects' | null; latest_at: string | null; latest_valid_until: string | null;
    status: 'no_vehicle' | 'missing' | 'expired' | 'defect';
  }[];
  defects: InspectionRecord[];
}

/** GET /v1/admin/drivers/:id/inspections */
export interface DriverInspections { required: boolean; valid_hours: number; status: InspectionStatus; vehicle: InspectionVehicleInfo | null; history: InspectionRecord[] }

/** Demo mode: one gasoline sedan, inspection kept in memory, same rules as the API. */
export class DemoInspection {
  private records: InspectionRecord[] = [];
  private vehicle: InspectionVehicleInfo = { id: 'demo-car', plate: 'FTX 123', make: 'Toyota', model: 'Camry', model_year: 2023, engine_type: 'hybrid', category: 'sedan' };
  /** fail builds the client's ApiError (passed in to keep this file free of an import cycle). */
  constructor(private fail: (status: number, code: string) => Error, private driverName = 'Chauffeur démo') {}

  status(): InspectionStatus {
    const l = this.records[0];
    if (!l) return 'missing';
    if (l.result === 'defects') return 'defect';
    return Date.parse(l.valid_until!) > Date.now() ? 'valid' : 'expired';
  }

  /** The API error code that keeps the driver out of taxi mode, or null. */
  taxiBlock(): string | null {
    const s = this.status();
    return s === 'valid' ? null : s === 'expired' ? 'inspection_expired' : s === 'defect' ? 'vehicle_defect_reported' : 'inspection_required';
  }

  form(): InspectionForm {
    const now = new Date();
    const applies = applicableItems(this.vehicle).map((i) => i.code);
    const items = Object.fromEntries(INSPECTION_ITEMS.map((i) => [i.code, applies.includes(i.code) ? 'ok' : 'na'])) as Record<InspectionItemCode, InspectionItemStatus>;
    const facts = (l: 'fr' | 'en') => ({ operator: 'Pro Taxi', driverName: this.driverName, date: inspectionDate(now, l), plate: this.vehicle.plate, items });
    return {
      required: true, valid_hours: 24, operator_name: 'Pro Taxi', status: this.status(), latest: this.records[0] ?? null,
      vehicle: this.vehicle, driver_name: this.driverName, text_version: INSPECTION_TEXT_VERSION,
      date: { fr: inspectionDate(now, 'fr'), en: inspectionDate(now, 'en') },
      items: INSPECTION_ITEMS.map((i) => ({ code: i.code, label: i.label, applies: applies.includes(i.code) })),
      certificate: { fr: certificateText('fr', facts('fr')), en: certificateText('en', facts('en')) },
    };
  }

  sign(b: InspectionSubmission, mode: string): InspectionSigned {
    if (mode === 'taxi' || mode === 'both') throw this.fail(409, 'go_offline_first');
    const applies = applicableItems(this.vehicle).map((i) => i.code);
    const items = {} as Record<InspectionItemCode, InspectionItemStatus>;
    for (const i of INSPECTION_ITEMS) {
      if (!applies.includes(i.code)) { items[i.code] = 'na'; continue; }
      const st = b.items[i.code];
      if (st !== 'ok' && st !== 'defect') throw this.fail(400, 'inspection_incomplete');
      items[i.code] = st;
    }
    const now = new Date();
    const defects = Object.values(items).includes('defect');
    const text = certificateText(b.locale, { operator: 'Pro Taxi', driverName: this.driverName, date: inspectionDate(now, b.locale), plate: this.vehicle.plate, items });
    const rec: InspectionRecord = {
      id: `demo-insp-${this.records.length + 1}`, driver_id: 'demo-driver', vehicle_id: this.vehicle.id, driver_name: this.driverName, plate: this.vehicle.plate,
      operator_name: 'Pro Taxi', result: defects ? 'defects' : 'passed', items: INSPECTION_ITEMS.map((i) => ({ code: i.code, status: items[i.code] })),
      defect_note: defects ? b.defect_note ?? null : null, text_version: INSPECTION_TEXT_VERSION, locale: b.locale, certificate_text: text,
      inspection_date: now.toISOString().slice(0, 10), certified_at: now.toISOString(),
      valid_until: defects ? null : new Date(now.getTime() + 24 * 3_600_000).toISOString(), review_note: null, reviewed_at: null, reviewed_by_name: null,
    };
    this.records.unshift(rec);
    return { id: rec.id, result: rec.result, certified_at: rec.certified_at, valid_until: rec.valid_until, certificate_text: text };
  }
}
