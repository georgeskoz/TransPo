import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import type { LiveHub } from './live/hub';

/**
 * GET /v1/admin/live: the staff live map (behind the /v1/admin/ staff check in routes.ts).
 * Drivers whose app is in a working mode (taxi, parcel or both), with their last GPS position from the
 * live store, and every trip that is still open (searching, driver on the way, on trip).
 * The portal polls it every few seconds; it reads, it never dispatches.
 */
const ACTIVE = ['requested', 'matched', 'arrived', 'in_progress', 'picked_up'];
/** A driver whose last fix is older than this is shown greyed out ("no signal"). */
const STALE_MS = 2 * 60_000;

export function registerAdminLive(app: FastifyInstance, deps: { db: pg.Pool; hub: LiveHub }) {
  const { db, hub } = deps;

  app.get('/v1/admin/live', async () => {
    const [online, open] = await Promise.all([
      db.query(
        `SELECT d.id, d.fleet_number, u.full_name, u.phone_e164 AS phone, d.active_mode, d.vehicle_type, d.taxi_approved
           FROM drivers d JOIN users u ON u.id = d.user_id
          WHERE d.active_mode <> 'offline' AND d.status = 'approved' AND d.deleted_at IS NULL
          LIMIT 2000`),
      db.query(
        `SELECT t.id, t.service_type, t.status, t.requested_at, t.scheduled_for, t.driver_id,
                t.pickup_address, t.dropoff_address, ru.full_name AS rider_name, t.street_hail, du.full_name AS driver_name, td.fleet_number AS driver_number,
                ST_Y(t.pickup_point::geometry) AS pickup_lat, ST_X(t.pickup_point::geometry) AS pickup_lng,
                ST_Y(t.dropoff_point::geometry) AS dropoff_lat, ST_X(t.dropoff_point::geometry) AS dropoff_lng
           FROM trips t LEFT JOIN users ru ON ru.id = t.customer_id
           LEFT JOIN drivers td ON td.id = t.driver_id LEFT JOIN users du ON du.id = td.user_id
          WHERE t.status = ANY($1) ORDER BY t.requested_at LIMIT 2000`, [ACTIVE]),
    ]);
    const now = Date.now();
    const states = new Map((await hub.store.snapshot(online.rows.map((r) => r.id))).map((s) => [s.driver_id, s]));
    const busy = new Set(open.rows.filter((t) => t.driver_id).map((t) => t.driver_id as string));
    return {
      at: new Date(now).toISOString(),
      drivers: online.rows.map((d) => {
        const s = states.get(d.id);
        return {
          id: d.id, fleet_number: d.fleet_number, full_name: d.full_name, phone: d.phone, mode: d.active_mode, vehicle_type: d.vehicle_type,
          lat: s?.lat ?? null, lng: s?.lng ?? null,
          seen_at: s ? new Date(s.seen).toISOString() : null,
          stale: !s || now - s.seen > STALE_MS,
          busy: busy.has(d.id) || (s ? s.active_trip_type !== 'none' : false),
        };
      }),
      trips: open.rows.map((t) => ({
        id: t.id, service_type: t.service_type, status: t.status, requested_at: t.requested_at, scheduled_for: t.scheduled_for,
        driver_id: t.driver_id, driver_name: t.driver_name, driver_number: t.driver_number, rider_name: t.rider_name, pickup_address: t.pickup_address, dropoff_address: t.dropoff_address,
        pickup: { lat: Number(t.pickup_lat), lng: Number(t.pickup_lng) }, dropoff: { lat: Number(t.dropoff_lat), lng: Number(t.dropoff_lng) },
      })),
    };
  });
}
