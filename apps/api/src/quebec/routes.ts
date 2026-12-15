import { logDriverEvent } from '../driver-events';
import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import { requireDriver, requireRole } from '../auth';
import type { QcBilling } from './billing';
import { QuebecReports, toCsv, type Report } from './reports';

export const VehicleBody = z.object({
  owner_name: z.string().trim().min(2).max(200),
  owner_contact: z.string().trim().max(300).optional(),
  owner_identifier: z.string().trim().max(50).optional(),
  registration_record_number: z.string().trim().max(50).optional(),
  plate: z.string().trim().toUpperCase().regex(/^[A-Z0-9 -]{2,10}$/),
  vin: z.string().trim().toUpperCase().regex(/^[A-HJ-NPR-Z0-9]{17}$/, 'vin_invalid'),
  make: z.string().trim().min(1).max(50),
  model: z.string().trim().min(1).max(50),
  model_year: z.number().int().min(1990).max(2100),
  odometer_km: z.number().int().min(0).max(2_000_000).optional(),
  category: z.enum(['sedan', 'adapted', 'accessible', 'limousine']).default('sedan'),
  has_taximeter: z.boolean().default(false),
  has_domelight: z.boolean().default(false),
  engine_type: z.enum(['electric', 'plug_in_hybrid', 'hybrid', 'gasoline', 'diesel', 'other']),
  /** "Numéro de dossier" printed on the driver's licence (CTQ registers and trip report). */
  licence_file_number: z.string().trim().min(5).max(20).optional(),
});

const REPORTS = ['ctq-trips', 'trip-register', 'adapted-requests', 'vehicles', 'drivers', 'driver-tax', 'redevance'] as const;

/** Low-emission within s. 157 of the Act: we count electric and plug-in hybrids (to confirm with the CTQ). */
export const lowEmission = (engine: string) => engine === 'electric' || engine === 'plug_in_hybrid';

/**
 * Quebec répartiteur / répondant duties: the vehicle register (drivers declare, staff verify), registers and
 * reports for the CTQ / SAAQ / transport ministry, Revenu Québec statements and billing status.
 */
export function registerQuebec(app: FastifyInstance, deps: { db: pg.Pool; billing: QcBilling; reports: QuebecReports }) {
  const { db, billing, reports } = deps;

  // ---------------------------------------------------------------- driver: my vehicle
  app.get('/v1/drivers/me/vehicle', async (req, reply) => {
    const me = await requireDriver(req, reply, db);
    if (!me) return reply;
    const row = (await db.query(
      `SELECT v.*, d.licence_file_number FROM drivers d LEFT JOIN vehicles v ON v.id = d.current_vehicle_id WHERE d.id = $1`, [me.driverId])).rows[0];
    return row?.id ? { ...vehicleView(row), licence_file_number: row.licence_file_number } : { vehicle: null, licence_file_number: row?.licence_file_number ?? null };
  });

  /** Declares (or corrects) the car the driver uses. A change needs staff verification again. */
  app.put('/v1/drivers/me/vehicle', async (req, reply) => {
    const me = await requireDriver(req, reply, db);
    if (!me) return reply;
    const b = VehicleBody.parse(req.body);
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      const cur = (await client.query(
        `SELECT v.id, v.registered_at FROM drivers d JOIN vehicles v ON v.id = d.current_vehicle_id WHERE d.id = $1 FOR UPDATE OF d`, [me.driverId])).rows[0];
      const vals = [b.owner_name, b.owner_contact ?? null, b.owner_identifier ?? null, b.registration_record_number ?? null, b.plate, b.vin,
        b.make, b.model, b.model_year, b.odometer_km ?? null, b.category, b.has_taximeter, b.has_domelight, b.engine_type, lowEmission(b.engine_type)];
      let id: string;
      if (cur && !cur.registered_at) {
        // Not verified yet: correct it in place.
        await client.query(
          `UPDATE vehicles SET owner_name=$2, owner_contact=$3, owner_identifier=$4, registration_record_number=$5, plate=$6, vin=$7, make=$8,
                  model=$9, model_year=$10, odometer_km_at_registration=$11, category=$12, has_taximeter=$13, has_domelight=$14,
                  engine_type=$15, low_emission=$16 WHERE id=$1`, [cur.id, ...vals]);
        id = cur.id;
      } else {
        const taken = (await client.query(`SELECT 1 FROM vehicles WHERE vin = $1 AND struck_off_at IS NULL AND registered_at IS NOT NULL`, [b.vin])).rowCount;
        if (taken) { await client.query('ROLLBACK'); return reply.status(409).send({ error: 'vehicle_already_registered' }); }
        id = (await client.query(
          `INSERT INTO vehicles (owner_name, owner_contact, owner_identifier, registration_record_number, plate, vin, make, model, model_year,
                                 odometer_km_at_registration, category, has_taximeter, has_domelight, engine_type, low_emission)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`, vals)).rows[0].id;
      }
      await client.query(
        `UPDATE drivers SET current_vehicle_id = $2, licence_file_number = COALESCE($3, licence_file_number) WHERE id = $1`,
        [me.driverId, id, b.licence_file_number ?? null]);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      if ((e as { code?: string }).code === '23505') return reply.status(409).send({ error: 'vehicle_already_registered' });
      throw e;
    } finally {
      client.release();
    }
    const row = (await db.query(`SELECT v.*, d.licence_file_number FROM drivers d JOIN vehicles v ON v.id = d.current_vehicle_id WHERE d.id = $1`, [me.driverId])).rows[0];
    return { ...vehicleView(row), licence_file_number: row.licence_file_number };
  });

  // ---------------------------------------------------------------- staff: vehicle register
  app.get('/v1/admin/vehicles', async (req, reply) => {
    if (!requireRole(req, reply, 'admin')) return reply;
    const { status } = z.object({ status: z.enum(['pending', 'registered', 'struck_off']).optional() }).parse(req.query);
    const { rows } = await db.query(
      `SELECT v.*, u.full_name AS driver_name, d.id AS driver_id, d.licence_file_number
         FROM vehicles v LEFT JOIN drivers d ON d.current_vehicle_id = v.id LEFT JOIN users u ON u.id = d.user_id
        WHERE ($1::text IS NULL
               OR ($1 = 'pending' AND v.registered_at IS NULL AND v.struck_off_at IS NULL)
               OR ($1 = 'registered' AND v.registered_at IS NOT NULL AND v.struck_off_at IS NULL)
               OR ($1 = 'struck_off' AND v.struck_off_at IS NOT NULL))
        ORDER BY v.created_at DESC LIMIT 500`, [status ?? null]);
    return rows.map((r) => ({ ...vehicleView(r), driver_id: r.driver_id, driver_name: r.driver_name, licence_file_number: r.licence_file_number }));
  });

  /** Staff checked the SAAQ documents for this car (s. 20 of the Act): it joins the register. */
  app.post('/v1/admin/vehicles/:id/verify', async (req, reply) => {
    const a = requireRole(req, reply, 'admin');
    if (!a) return reply;
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const row = (await db.query(
      `UPDATE vehicles SET conditions_verified_at = now(), verified_by = $2, registered_at = COALESCE(registered_at, now())
        WHERE id = $1 AND struck_off_at IS NULL RETURNING *`, [id, a.userId])).rows[0];
    if (!row) return reply.status(404).send({ error: 'vehicle_not_found' });
    await logDriverEvent(db, { vehicleId: id }, a.userId, 'vehicle_verified', { plate: row.plate });
    return vehicleView(row);
  });

  app.post('/v1/admin/vehicles/:id/strike-off', async (req, reply) => {
    if (!requireRole(req, reply, 'admin')) return reply;
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const row = (await db.query(`UPDATE vehicles SET struck_off_at = now() WHERE id = $1 AND struck_off_at IS NULL RETURNING *`, [id])).rows[0];
    if (!row) return reply.status(404).send({ error: 'vehicle_not_found' });
    await logDriverEvent(db, { vehicleId: id }, req.auth?.userId, 'vehicle_struck_off', { plate: row.plate });
    // The driver can't take Quebec rides in it any more.
    await db.query(`UPDATE drivers SET current_vehicle_id = NULL WHERE current_vehicle_id = $1`, [id]);
    return vehicleView(row);
  });

  // ---------------------------------------------------------------- staff: reports
  app.get('/v1/admin/quebec/reports/:kind', async (req, reply) => {
    if (!requireRole(req, reply, 'admin')) return reply;
    const { kind } = z.object({ kind: z.enum(REPORTS) }).parse(req.params);
    const q = z.object({ period: z.string().optional(), format: z.enum(['json', 'csv']).default('json') }).parse(req.query);
    const needsPeriod = !['vehicles', 'drivers'].includes(kind);
    if (needsPeriod && !q.period) return reply.status(400).send({ error: 'period_required', detail: 'period=2026-Q4 or period=2026-11' });
    let r: Report;
    try {
      switch (kind) {
        case 'ctq-trips': r = await reports.ctqTripReport(q.period!); break;
        case 'trip-register': r = await reports.tripRegister(q.period!); break;
        case 'adapted-requests': r = await reports.adaptedRequests(q.period!); break;
        case 'vehicles': r = await reports.vehicleRegister(); break;
        case 'drivers': r = await reports.driverRegister(); break;
        case 'driver-tax': r = await reports.driverTaxStatements(q.period!); break;
        case 'redevance': r = await reports.redevanceSummary(q.period!); break;
      }
    } catch (e) {
      if ((e as Error).message.startsWith('period')) return reply.status(400).send({ error: 'invalid_period', detail: (e as Error).message });
      throw e;
    }
    req.log.info({ report: kind, period: q.period, by: req.auth?.userId }, 'quebec report exported');
    if (q.format === 'csv') {
      return reply
        .header('content-type', 'text/csv; charset=utf-8')
        .header('content-disposition', `attachment; filename="${kind}${q.period ? `-${q.period}` : ''}.csv"`)
        .send(toCsv(r));
    }
    return r;
  });

  // ---------------------------------------------------------------- staff: Revenu Québec transmissions
  app.get('/v1/admin/quebec/billing', async (req, reply) => {
    if (!requireRole(req, reply, 'admin')) return reply;
    return billing.status();
  });

  app.post('/v1/admin/quebec/billing/retry', async (req, reply) => {
    if (!requireRole(req, reply, 'admin')) return reply;
    return { retried: await billing.retryPending() };
  });
}

export function vehicleView(v: Record<string, any>) {
  return {
    vehicle: {
      id: v.id, owner_name: v.owner_name, owner_contact: v.owner_contact, owner_identifier: v.owner_identifier,
      registration_record_number: v.registration_record_number, plate: v.plate, vin: v.vin, make: v.make, model: v.model,
      model_year: v.model_year, colour: v.colour ?? null, odometer_km: v.odometer_km_at_registration, category: v.category, has_taximeter: v.has_taximeter,
      has_domelight: v.has_domelight, engine_type: v.engine_type, low_emission: v.low_emission,
      status: v.struck_off_at ? 'struck_off' : v.registered_at ? 'registered' : 'pending',
      registered_at: v.registered_at, struck_off_at: v.struck_off_at,
    },
  };
}
