import type pg from 'pg';

/** What staff did to a driver account (driver_events): the audit trail on the portal's driver page. */
export type DriverEventKind =
  | 'status' | 'account_disabled' | 'account_enabled' | 'document_verified' | 'document_rejected'
  | 'vehicle_verified' | 'vehicle_struck_off' | 'tax_remitter' | 'note' | 'profile_updated' | 'vehicle_updated';

type Db = Pick<pg.Pool, 'query'>;

/** Records one event. `driver` is a driver id, or `{ userId }` for account actions (nothing kept for non-drivers). */
export async function logDriverEvent(db: Db, driver: string | { userId: string } | { vehicleId: string }, staffUserId: string | null | undefined,
  kind: DriverEventKind, detail: Record<string, unknown> = {}, note?: string | null) {
  const target = typeof driver === 'string'
    ? { sql: 'SELECT $1::uuid AS id', arg: driver }
    : 'userId' in driver
      ? { sql: 'SELECT id FROM drivers WHERE user_id = $1', arg: driver.userId }
      : { sql: 'SELECT id FROM drivers WHERE current_vehicle_id = $1', arg: driver.vehicleId };
  await db.query(
    `INSERT INTO driver_events (driver_id, staff_user_id, kind, detail, note)
     SELECT d.id, $2, $3, $4::jsonb, $5 FROM (${target.sql}) d`,
    [target.arg, staffUserId ?? null, kind, JSON.stringify(detail), note || null]);
}
