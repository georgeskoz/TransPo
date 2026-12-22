import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import {
  INSPECTION_ITEMS, INSPECTION_TEXT_VERSION, applicableItems, certificateText, inspectionDate,
  type InspectionItemCode, type InspectionItemStatus, type InspectionLocale,
} from '@transpo/onboarding';
import { requireDriver, requireRole } from './auth';

/**
 * Daily vehicle inspection (Pro Taxi). In markets that require it (market_settings.inspection, Quebec by
 * default), a taxi driver certifies a checklist for the car on file before going online for taxi rides.
 * A certification is valid for `valid_hours` (24) from the moment it is signed; a defect report blocks taxi
 * until the driver certifies again without defects. Records never change (database trigger).
 *
 *   GET  /v1/drivers/me/inspection             rule, status, latest record, checklist and certificate preview
 *   POST /v1/drivers/me/inspection             sign a certification or a defect report (any time except during a taxi ride)
 *   GET  /v1/admin/inspections                 drivers who can't take taxi rides for lack of a valid inspection, and recent defect reports
 *   GET  /v1/admin/inspections/:id             one record with the exact signed text
 *   POST /v1/admin/inspections/:id/review      staff note that a defect report was seen / handled
 *   GET  /v1/admin/drivers/:id/inspections     one driver's records, newest first
 */

export type InspectionStatus = 'not_required' | 'valid' | 'missing' | 'expired' | 'defect' | 'no_vehicle';

export interface InspectionRule { required: boolean; valid_hours: number; operator_name: string }

const RECORD_COLS = `i.id, i.driver_id, i.vehicle_id, i.driver_name, i.plate, i.operator_name, i.result, i.items, i.defect_note,
  i.text_version, i.locale, i.certificate_text, to_char(i.inspection_date, 'YYYY-MM-DD') AS inspection_date, i.certified_at, i.valid_until,
  r.note AS review_note, r.reviewed_at, ru.full_name AS reviewed_by_name`;
const RECORD_FROM = `vehicle_inspections i LEFT JOIN vehicle_inspection_reviews r ON r.inspection_id = i.id LEFT JOIN users ru ON ru.id = r.reviewed_by`;

export class Inspections {
  constructor(private db: pg.Pool) {}

  async rule(driverId: string): Promise<InspectionRule> {
    const r = (await this.db.query(`SELECT * FROM driver_inspection_rule($1)`, [driverId])).rows[0];
    return { required: !!r?.required, valid_hours: r?.valid_hours ?? 24, operator_name: r?.operator_name ?? 'TransPo' };
  }

  /** The driver's status, the latest record and the car on file. */
  async state(driverId: string) {
    const [rule, row] = await Promise.all([
      this.rule(driverId),
      this.db.query(
        `SELECT d.current_vehicle_id, u.full_name, v.plate, v.make, v.model, v.model_year, v.engine_type, v.category, v.struck_off_at
           FROM drivers d JOIN users u ON u.id = d.user_id LEFT JOIN vehicles v ON v.id = d.current_vehicle_id WHERE d.id = $1`, [driverId]),
    ]);
    const d = row.rows[0];
    const latest = (await this.db.query(`SELECT ${RECORD_COLS} FROM ${RECORD_FROM} WHERE i.driver_id = $1 ORDER BY i.certified_at DESC LIMIT 1`, [driverId])).rows[0] ?? null;
    const vehicle = d?.current_vehicle_id && !d.struck_off_at
      ? { id: d.current_vehicle_id as string, plate: d.plate as string, make: d.make, model: d.model, model_year: d.model_year, engine_type: d.engine_type, category: d.category }
      : null;
    let status: InspectionStatus;
    if (!rule.required) status = 'not_required';
    else if (!vehicle) status = 'no_vehicle';
    else if (!latest || latest.vehicle_id !== vehicle.id) status = 'missing';
    else if (latest.result === 'defects') status = 'defect';
    else if (new Date(latest.valid_until).getTime() <= Date.now()) status = 'expired';
    else status = 'valid';
    return { rule, status, latest, vehicle, driver_name: (d?.full_name as string | null) ?? null };
  }

  /** null when the driver may take taxi rides as far as the inspection goes, else the API error code. */
  async taxiBlock(driverId: string): Promise<'inspection_required' | 'inspection_expired' | 'vehicle_defect_reported' | null> {
    const s = await this.state(driverId);
    if (s.status === 'not_required' || s.status === 'valid') return null;
    // No car on file: the Quebec car check (vehicle_not_registered) explains it, but block here too.
    if (s.status === 'expired') return 'inspection_expired';
    if (s.status === 'defect') return 'vehicle_defect_reported';
    return 'inspection_required';
  }
}

const SignBody = z.object({
  items: z.record(z.enum(INSPECTION_ITEMS.map((i) => i.code) as [InspectionItemCode, ...InspectionItemCode[]]), z.enum(['ok', 'defect', 'na'])),
  defect_note: z.string().trim().max(1000).optional(),
  locale: z.enum(['fr', 'en']),
  text_version: z.string().max(20),
  /** The driver ticked "I certify". */
  certify: z.literal(true),
});

function preview(locale: InspectionLocale, rule: InspectionRule, name: string, plate: string, codes: InspectionItemCode[], at: Date) {
  const items: Partial<Record<InspectionItemCode, InspectionItemStatus>> = {};
  for (const i of INSPECTION_ITEMS) items[i.code] = codes.includes(i.code) ? 'ok' : 'na';
  return certificateText(locale, { operator: rule.operator_name, driverName: name, date: inspectionDate(at, locale), plate, items });
}

export function registerInspections(app: FastifyInstance, deps: {
  db: pg.Pool; inspections: Inspections;
  /** After a new record: refresh the driver in live dispatch (taxi offers stop or resume). */
  onChanged?: (driverId: string) => Promise<void>;
}) {
  const { db, inspections } = deps;

  app.get('/v1/drivers/me/inspection', async (req, reply) => {
    const me = await requireDriver(req, reply, db);
    if (!me) return reply;
    const s = await inspections.state(me.driverId);
    const items = s.vehicle ? applicableItems(s.vehicle) : [];
    const now = new Date();
    const name = s.driver_name ?? '';
    return {
      required: s.rule.required,
      valid_hours: s.rule.valid_hours,
      operator_name: s.rule.operator_name,
      status: s.status,
      latest: s.latest,
      vehicle: s.vehicle,
      driver_name: s.driver_name,
      text_version: INSPECTION_TEXT_VERSION,
      date: { fr: inspectionDate(now, 'fr'), en: inspectionDate(now, 'en') },
      /** Every item, with whether it applies to the car on file (electric / adapted items only when they do). */
      items: INSPECTION_ITEMS.map((i) => ({ code: i.code, label: i.label, applies: items.some((x) => x.code === i.code) })),
      /** The certificate as it reads when nothing is wrong. */
      certificate: s.vehicle ? {
        fr: preview('fr', s.rule, name, s.vehicle.plate, items.map((i) => i.code), now),
        en: preview('en', s.rule, name, s.vehicle.plate, items.map((i) => i.code), now),
      } : null,
    };
  });

  app.post('/v1/drivers/me/inspection', async (req, reply) => {
    const me = await requireDriver(req, reply, db);
    if (!me) return reply;
    const parsed = SignBody.safeParse(req.body ?? {});
    if (!parsed.success) return reply.status(400).send({ error: 'invalid_inspection', detail: parsed.error.issues[0]?.message });
    const b = parsed.data;
    if (b.text_version !== INSPECTION_TEXT_VERSION) return reply.status(409).send({ error: 'inspection_text_changed' });
    const s = await inspections.state(me.driverId);
    if (!s.vehicle) return reply.status(409).send({ error: 'vehicle_required', detail: 'Add your car before the inspection.' });
    if (!s.driver_name?.trim()) return reply.status(409).send({ error: 'name_required' });
    // Online is fine (renewing before the 24 hours run out), but not with a passenger or on the way to one.
    const riding = await db.query(
      `SELECT 1 FROM trips WHERE driver_id = $1 AND service_type = 'taxi' AND status IN ('matched', 'arrived', 'in_progress') LIMIT 1`, [me.driverId]);
    if (riding.rowCount) return reply.status(409).send({ error: 'finish_ride_first', detail: 'Finish the taxi ride before the inspection.' });
    const applies = applicableItems(s.vehicle).map((i) => i.code);
    const items: Partial<Record<InspectionItemCode, InspectionItemStatus>> = {};
    for (const i of INSPECTION_ITEMS) {
      if (!applies.includes(i.code)) { items[i.code] = 'na'; continue; }
      const st = b.items[i.code];
      if (st !== 'ok' && st !== 'defect') return reply.status(400).send({ error: 'inspection_incomplete', item: i.code });
      items[i.code] = st;
    }
    const defects = Object.values(items).includes('defect');
    const now = new Date();
    const text = certificateText(b.locale, {
      operator: s.rule.operator_name, driverName: s.driver_name.trim(), date: inspectionDate(now, b.locale), plate: s.vehicle.plate, items,
    }) + (defects && b.defect_note ? (b.locale === 'fr' ? ` Note : ${b.defect_note}` : ` Note: ${b.defect_note}`) : '');
    const row = (await db.query(
      `INSERT INTO vehicle_inspections (driver_id, vehicle_id, driver_name, plate, operator_name, result, items, defect_note,
                                        text_version, locale, certificate_text, inspection_date, certified_at, valid_until)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, ($12::timestamptz AT TIME ZONE 'America/Toronto')::date, $12,
               CASE WHEN $6 = 'passed' THEN $12::timestamptz + make_interval(hours => $13) END)
       RETURNING id, result, certified_at, valid_until, certificate_text`,
      [me.driverId, s.vehicle.id, s.driver_name.trim(), s.vehicle.plate, s.rule.operator_name, defects ? 'defects' : 'passed',
        JSON.stringify(INSPECTION_ITEMS.map((i) => ({ code: i.code, status: items[i.code] }))), defects ? b.defect_note || null : null,
        INSPECTION_TEXT_VERSION, b.locale, text, now.toISOString(), s.rule.valid_hours])).rows[0];
    req.log.info({ driver: me.driverId, inspection: row.id, result: row.result }, 'vehicle inspection signed');
    await deps.onChanged?.(me.driverId).catch((e) => req.log.warn(e, 'inspection refresh'));
    return reply.status(201).send(row);
  });

  // ---------------------------------------------------------------- staff
  app.get('/v1/admin/inspections', async (req, reply) => {
    if (!requireRole(req, reply, 'admin')) return reply;
    // Approved taxi drivers who must certify and have no valid certification right now.
    const blocked = (await db.query(
      `SELECT d.id AS driver_id, u.full_name, u.phone_e164 AS phone, d.active_mode, v.plate,
              l.id AS latest_id, l.result AS latest_result, l.certified_at AS latest_at, l.valid_until AS latest_valid_until,
              l.vehicle_id IS DISTINCT FROM d.current_vehicle_id AS other_vehicle,
              CASE WHEN d.current_vehicle_id IS NULL THEN 'no_vehicle'
                   WHEN l.id IS NULL OR l.vehicle_id <> d.current_vehicle_id THEN 'missing'
                   WHEN l.result = 'defects' THEN 'defect' ELSE 'expired' END AS status
         FROM drivers d JOIN users u ON u.id = d.user_id
         LEFT JOIN vehicles v ON v.id = d.current_vehicle_id
         LEFT JOIN LATERAL (SELECT * FROM vehicle_inspections x WHERE x.driver_id = d.id ORDER BY x.certified_at DESC LIMIT 1) l ON true
        WHERE d.status = 'approved' AND d.taxi_approved AND d.deleted_at IS NULL AND u.disabled_at IS NULL
          AND NOT driver_inspection_ok(d.id)
        ORDER BY (l.result = 'defects') DESC NULLS LAST, u.full_name NULLS LAST LIMIT 500`)).rows;
    const defects = (await db.query(
      `SELECT ${RECORD_COLS} FROM ${RECORD_FROM} WHERE i.result = 'defects' AND i.certified_at > now() - interval '30 days'
        ORDER BY i.certified_at DESC LIMIT 200`)).rows;
    return { blocked, defects };
  });

  app.get('/v1/admin/inspections/:id', async (req, reply) => {
    if (!requireRole(req, reply, 'admin')) return reply;
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const row = (await db.query(`SELECT ${RECORD_COLS} FROM ${RECORD_FROM} WHERE i.id = $1`, [id])).rows[0];
    return row ?? reply.status(404).send({ error: 'inspection_not_found' });
  });

  app.post('/v1/admin/inspections/:id/review', async (req, reply) => {
    const me = requireRole(req, reply, 'admin');
    if (!me) return reply;
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const { note } = z.object({ note: z.string().trim().max(1000).optional() }).parse(req.body ?? {});
    const row = (await db.query(
      `INSERT INTO vehicle_inspection_reviews (inspection_id, reviewed_by, note)
       SELECT id, $2, $3 FROM vehicle_inspections WHERE id = $1
       ON CONFLICT (inspection_id) DO UPDATE SET reviewed_by = EXCLUDED.reviewed_by, note = EXCLUDED.note, reviewed_at = now()
       RETURNING inspection_id, note, reviewed_at`, [id, me.userId, note || null])).rows[0];
    return row ?? reply.status(404).send({ error: 'inspection_not_found' });
  });

  app.get('/v1/admin/drivers/:id/inspections', async (req, reply) => {
    if (!requireRole(req, reply, 'admin')) return reply;
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const s = await inspections.state(id);
    const history = (await db.query(`SELECT ${RECORD_COLS} FROM ${RECORD_FROM} WHERE i.driver_id = $1 ORDER BY i.certified_at DESC LIMIT 200`, [id])).rows;
    return { required: s.rule.required, valid_hours: s.rule.valid_hours, status: s.status, vehicle: s.vehicle, history };
  });
}

/**
 * Drivers in taxi mode whose inspection is no longer valid (expired, or the market now requires one) leave
 * taxi mode once no taxi trip is under way: taxi -> offline, both -> parcel. Returns how many.
 * With `driverId`, only that driver (a defect just reported while online).
 */
export async function expireInspections(db: pg.Pool, after: (driverId: string, mode: 'offline' | 'parcel') => Promise<void>, driverId?: string) {
  const { rows } = await db.query(
    `UPDATE drivers d SET active_mode = CASE WHEN d.active_mode = 'both' THEN 'parcel' ELSE 'offline' END
      WHERE d.active_mode IN ('taxi', 'both') AND ($1::uuid IS NULL OR d.id = $1) AND NOT driver_inspection_ok(d.id)
        AND NOT EXISTS (SELECT 1 FROM trips t WHERE t.driver_id = d.id AND t.service_type = 'taxi'
                         AND t.status IN ('matched', 'arrived', 'in_progress'))
      RETURNING d.id, d.active_mode`, [driverId ?? null]);
  for (const d of rows) await after(d.id, d.active_mode);
  return rows.length;
}
