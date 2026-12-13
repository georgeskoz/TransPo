// Daily vehicle inspection in tests: certify through the API, insert a certification directly, and remove
// test records (they are protected by a trigger, which the transpo.purge_inspections setting lifts).
import type pg from 'pg';

type Headers = Record<string, string>;
type Inject = (opts: { method: 'GET' | 'POST'; url: string; headers: Headers; payload?: any }) => PromiseLike<{ statusCode: number; json: () => any }>;

/** The driver ticks every item that applies and certifies. Returns the response of the POST. */
export async function certifyInspection(inject: Inject, headers: Headers, opts: { defects?: string[]; locale?: 'fr' | 'en' } = {}) {
  const form = (await inject({ method: 'GET', url: '/v1/drivers/me/inspection', headers })).json();
  const items: Record<string, string> = {};
  for (const i of form.items) if (i.applies) items[i.code] = opts.defects?.includes(i.code) ? 'defect' : 'ok';
  return inject({ method: 'POST', url: '/v1/drivers/me/inspection', headers, payload: { items, locale: opts.locale ?? 'fr', text_version: form.text_version, certify: true } });
}

/** A valid certification for the driver's car on file, without the API (for tests that insert drivers). */
export async function insertCertification(db: pg.Pool, driverId: string) {
  await db.query(
    `INSERT INTO vehicle_inspections (driver_id, vehicle_id, driver_name, plate, operator_name, result, items, text_version, locale,
                                      certificate_text, inspection_date, valid_until)
     SELECT d.id, d.current_vehicle_id, 'Test', v.plate, 'Pro Taxi', 'passed', '[]', 'v1', 'fr', 'test', current_date, now() + interval '24 hours'
       FROM drivers d JOIN vehicles v ON v.id = d.current_vehicle_id WHERE d.id = $1`, [driverId]);
}

/** Deletes the test drivers' inspection records (before deleting the drivers or their cars). */
export async function purgeInspections(db: pg.Pool, driverIds: string[]) {
  const c = await db.connect();
  try {
    await c.query('BEGIN');
    await c.query(`SET LOCAL transpo.purge_inspections = 'on'`);
    await c.query(`DELETE FROM vehicle_inspections WHERE driver_id = ANY($1)`, [driverIds]);
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
}
