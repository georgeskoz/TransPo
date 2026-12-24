/**
 * In-app account deletion (App Store guideline 5.1.1(v), Google Play account deletion policy).
 *
 *   GET  /v1/me/deletion          what will happen, and anything that blocks deletion right now
 *   POST /v1/me/deletion/code     sends a fresh code to the account's phone (or email) to confirm
 *   POST /v1/me/delete            { challenge_id, code } deletes the account at once
 *   POST /v1/admin/users/:id/delete   staff, for requests made by email or the web form
 *
 * Deleting removes the person's identity and personal data immediately: name, phone, email, sessions,
 * push tokens, sign-in codes, saved cards (Stripe customer), driver document photos and the data read from
 * them, tax numbers, payout account link and GPS trails. Trip, payment, refund and receipt rows are kept,
 * linked only to the anonymous user id, until `retain_until` because tax law requires them (6 years from
 * the end of the tax year, CRA and Revenu Québec). `purgeExpiredAccounts` removes them after that.
 * See docs/ACCOUNT-DELETION.md.
 */
import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import { isAdminStaff, requireAuth, requireRole, type AppRole, type AuthHelpers } from './auth';
import type { ObjectStore } from './storage';
import type { PaymentGateway, StripeAccountKey } from './payments/gateway';
import type { LiveHub } from './live/hub';

/** Tax records: 6 years after the end of the tax year (Income Tax Act s.230(4), Excise Tax Act s.286(3), Quebec TAA s.35). */
export const RETENTION_YEARS = 6;
const ACTIVE_TRIP = ['requested', 'matched', 'arrived', 'in_progress', 'picked_up'];
const UNSETTLED_PAYMENT = ['pending', 'requires_action', 'authorized'];

export type Blocker =
  | { code: 'active_trip'; trip_ids: string[] }
  | { code: 'unsettled_payment'; trip_ids: string[] }
  | { code: 'unpaid_payouts'; amount_cents: number; transfers: number }
  | { code: 'staff_account' };

export interface DeletionDeps {
  db: pg.Pool;
  auth: AuthHelpers;
  store: ObjectStore;
  /** The Stripe gateway of an account (taxi = main, parcel = deliveries); null when payments are off. */
  gateway: (account?: StripeAccountKey) => PaymentGateway | null;
  hub: LiveHub;
  now?: () => Date;
  log?: (msg: string, err?: unknown) => void;
}

/** Jan 1 of the 7th year after `deletedAt` (Toronto time): 6 full tax years after the last possible transaction. */
export function retainUntil(deletedAt: Date): string {
  const year = Number(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', year: 'numeric' }).format(deletedAt));
  return `${year + RETENTION_YEARS + 1}-01-01`;
}

/** What stops this account from being deleted right now. Empty = can delete. */
export async function deletionBlockers(db: pg.Pool | pg.ClientBase, userId: string, opts: { ignoreUnpaidPayouts?: boolean } = {}): Promise<Blocker[]> {
  const blockers: Blocker[] = [];
  const driver = (await db.query(`SELECT id FROM drivers WHERE user_id = $1`, [userId])).rows[0] as { id: string } | undefined;

  const active = await db.query(
    `SELECT id FROM trips WHERE (customer_id = $1 OR driver_id = $2) AND status = ANY($3) ORDER BY requested_at`,
    [userId, driver?.id ?? null, ACTIVE_TRIP]);
  if (active.rowCount) blockers.push({ code: 'active_trip', trip_ids: active.rows.map((r) => r.id) });

  // A hold or charge still in progress on the rider's card must finish first (it could still be captured or released).
  const unsettled = await db.query(
    `SELECT DISTINCT p.trip_id FROM payments p JOIN trips t ON t.id = p.trip_id
      WHERE t.customer_id = $1 AND p.status = ANY($2) AND NOT (t.status = ANY($3))`,
    [userId, UNSETTLED_PAYMENT, ACTIVE_TRIP]);
  if (unsettled.rowCount) blockers.push({ code: 'unsettled_payment', trip_ids: unsettled.rows.map((r) => r.trip_id) });

  // Money we still owe the driver: deleting would cut the link to their payout account.
  if (driver && !opts.ignoreUnpaidPayouts) {
    const owed = (await db.query(
      `SELECT count(*)::int AS n, coalesce(sum(amount_cents - reversed_cents), 0)::int AS cents
         FROM driver_transfers WHERE driver_id = $1 AND status IN ('held', 'failed') AND amount_cents > reversed_cents`,
      [driver.id])).rows[0];
    if (owed.n > 0) blockers.push({ code: 'unpaid_payouts', amount_cents: owed.cents, transfers: owed.n });
  }

  // Staff access is removed by another admin (scripts/add-staff.mjs --remove), so nobody locks the portal out by accident.
  if ((await db.query(`SELECT 1 FROM staff_members WHERE user_id = $1`, [userId])).rowCount) blockers.push({ code: 'staff_account' });
  return blockers;
}

export interface DeletionResult { user_id: string; driver_id: string | null; deleted_at: string; retain_until: string }

/**
 * Deletes (anonymises) the account. Checks blockers inside the transaction, with the user row locked,
 * so a trip booked at the same moment can't slip through. Outside services are cleaned up after commit;
 * failures are recorded in account_deletions.pending_external for retry.
 */
export async function deleteAccount(
  deps: DeletionDeps, userId: string,
  via: 'rider_app' | 'driver_app' | 'web' | 'staff',
  opts: { processedBy?: string; ignoreUnpaidPayouts?: boolean } = {},
): Promise<{ ok: true; result: DeletionResult } | { ok: false; blockers: Blocker[] } | { ok: false; error: 'account_not_found' | 'already_deleted' }> {
  const now = (deps.now ?? (() => new Date()))();
  const client = await deps.db.connect();
  let storageKeys: string[] = [];
  let stripeCustomers: { id: string; account: StripeAccountKey }[] = [];
  let driverId: string | null = null;
  let result: DeletionResult;
  try {
    await client.query('BEGIN');
    const u = (await client.query(`SELECT id, deleted_at, phone_e164, lower(email) AS email FROM users WHERE id = $1 FOR UPDATE`, [userId])).rows[0];
    if (!u) { await client.query('ROLLBACK'); return { ok: false, error: 'account_not_found' }; }
    if (u.deleted_at) { await client.query('ROLLBACK'); return { ok: false, error: 'already_deleted' }; }
    const blockers = await deletionBlockers(client, userId, { ignoreUnpaidPayouts: opts.ignoreUnpaidPayouts });
    if (blockers.length) { await client.query('ROLLBACK'); return { ok: false, blockers }; }

    driverId = (await client.query(`SELECT id FROM drivers WHERE user_id = $1 FOR UPDATE`, [userId])).rows[0]?.id ?? null;

    // Sign-in codes sent to this phone/email (they hold the destination).
    await client.query(`DELETE FROM otp_challenges WHERE destination = ANY($1)`, [[u.phone_e164, u.email].filter(Boolean)]);

    // Identity. The row stays (trips and payments point at it) but no longer says who it was.
    // Phone and email are freed, so signing in again with them creates a brand-new account.
    await client.query(
      `UPDATE users SET phone_e164 = NULL, email = NULL, full_name = NULL, phone_verified_at = NULL, email_verified_at = NULL,
              disabled_at = $2, deleted_at = $2 WHERE id = $1`, [userId, now]);
    // Sessions (and their push tokens, by cascade). Tokens already issued stop working on the next request.
    await client.query(`DELETE FROM push_tokens WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM otp_challenges WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM user_consents WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM auth_sessions WHERE user_id = $1`, [userId]);

    // Saved cards: the Stripe customer is deleted after commit.
    // One customer per Stripe account the rider paid through (taxi, parcel).
    stripeCustomers = (await client.query(`DELETE FROM payment_customers WHERE user_id = $1 RETURNING stripe_customer_id, stripe_account`, [userId])).rows
      .map((r) => ({ id: r.stripe_customer_id as string, account: r.stripe_account as StripeAccountKey }));

    // Rider side: recipients' details, instructions, tracking links and delivery photos on their parcels
    // (not needed for tax records).
    const pods = await client.query(
      `UPDATE parcels p SET recipient_name = NULL, recipient_phone = NULL, instructions = NULL, pickup_instructions = NULL,
              pickup_details = NULL, dropoff_details = NULL,
              tracking_token_hash = NULL, pod_storage_key = NULL, pickup_photo_key = NULL, contents = NULL,
              pod_erased_at = CASE WHEN COALESCE(old.pod_storage_key, old.pickup_photo_key) IS NOT NULL THEN $2::timestamptz ELSE p.pod_erased_at END
         FROM trips t, parcels old
        WHERE t.id = p.trip_id AND t.customer_id = $1 AND old.id = p.id
        RETURNING old.pod_storage_key, old.pickup_photo_key`, [userId, now]);
    storageKeys.push(...pods.rows.flatMap((r) => [r.pod_storage_key, r.pickup_photo_key]).filter(Boolean));
    // Taxis they ordered for someone else: that passenger's name and phone.
    await client.query(`UPDATE trips SET passenger_name = NULL, passenger_phone = NULL, passenger_tracking_hash = NULL WHERE customer_id = $1 AND passenger_phone IS NOT NULL`, [userId]);
    // Their notes to drivers (free text).
    await client.query(`UPDATE trips SET rider_note = NULL, pet_note = NULL WHERE customer_id = $1 AND (rider_note IS NOT NULL OR pet_note IS NOT NULL)`, [userId]);
    // What they wrote when reporting a ride. The category and outcome stay for staff.
    await client.query(`UPDATE trip_reports SET message = NULL WHERE reporter_id = $1 AND message IS NOT NULL`, [userId]);
    // GPS trails of their trips (rider or driver). Fares and distances stay on the trip rows.
    await client.query(
      `DELETE FROM trip_locations WHERE trip_id IN (SELECT id FROM trips WHERE customer_id = $1 OR driver_id = $2)`,
      [userId, driverId]);

    if (driverId) {
      // Driver side: off the road, documents and the data read from them, tax numbers, payout link.
      const photo = (await client.query(`SELECT photo_storage_key AS key FROM drivers WHERE id = $1`, [driverId])).rows[0]?.key;
      if (photo) storageKeys.push(photo);
      // Permit rows keep only type, place, dates and review outcome (licensing audit trail).
      await client.query(
        `UPDATE drivers SET status = 'suspended', active_mode = 'offline', gst_hst_number = NULL, qst_number = NULL, photo_storage_key = NULL, home_address = NULL, deleted_at = $2,
                -- Leaves the Quebec drivers register (kept until the purge, like the trips).
                struck_off_at = COALESCE(struck_off_at, $2)
          WHERE id = $1`, [driverId, now]);
      const docs = await client.query(
        `UPDATE driver_permits p SET document_data = '{}', storage_key = NULL, review_note = NULL
           FROM driver_permits old WHERE old.id = p.id AND p.driver_id = $1 RETURNING old.storage_key`, [driverId]);
      storageKeys.push(...docs.rows.map((r) => r.storage_key).filter(Boolean));
      await client.query(`DELETE FROM driver_payout_accounts WHERE driver_id = $1`, [driverId]);
    }

    result = { user_id: userId, driver_id: driverId, deleted_at: now.toISOString(), retain_until: retainUntil(now) };
    await client.query(
      `INSERT INTO account_deletions (user_id, driver_id, requested_via, processed_by, deleted_at, retain_until)
       VALUES ($1, $2, $3, $4, $5, $6)`, [userId, driverId, via, opts.processedBy ?? null, now, result.retain_until]);
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }

  // Live sockets and in-memory dispatch state.
  await deps.hub.disconnect('rider', userId).catch((e) => deps.log?.('account deletion: live disconnect failed', e));
  if (driverId) await deps.hub.disconnect('driver', driverId).catch((e) => deps.log?.('account deletion: live disconnect failed', e));

  // Outside services. A failure doesn't undo the deletion: it is queued for retryPendingExternal.
  const pending: { kind: 'stripe_customer' | 'object'; id: string; account?: StripeAccountKey }[] = [];
  for (const c of stripeCustomers) {
    const gw = deps.gateway(c.account);
    try {
      if (!gw) throw new Error('payments off');
      await gw.deleteCustomer(c.id);
    } catch (e) {
      deps.log?.('account deletion: stripe customer not deleted yet', e);
      pending.push({ kind: 'stripe_customer', id: c.id, account: c.account });
    }
  }
  storageKeys = [...new Set(storageKeys)];
  for (const key of storageKeys) {
    try { await deps.store.delete(key); } catch (e) {
      deps.log?.('account deletion: file not deleted yet', e);
      pending.push({ kind: 'object', id: key });
    }
  }
  if (pending.length) {
    await deps.db.query(`UPDATE account_deletions SET pending_external = $2 WHERE user_id = $1`, [userId, JSON.stringify(pending)]);
  }
  return { ok: true, result: result! };
}

/** Retries outside clean-up that failed at deletion time. Run with the purge job. */
export async function retryPendingExternal(deps: Pick<DeletionDeps, 'db' | 'store' | 'gateway' | 'log'>) {
  const { rows } = await deps.db.query(`SELECT user_id, pending_external FROM account_deletions WHERE pending_external <> '[]'::jsonb`);
  for (const r of rows) {
    const left: { kind: string; id: string; account?: StripeAccountKey }[] = [];
    for (const item of r.pending_external as { kind: string; id: string; account?: StripeAccountKey }[]) {
      try {
        if (item.kind === 'stripe_customer') {
          const gw = deps.gateway(item.account);
          if (!gw) throw new Error('payments off');
          await gw.deleteCustomer(item.id);
        } else await deps.store.delete(item.id);
      } catch (e) { deps.log?.('account deletion retry failed', e); left.push(item); }
    }
    await deps.db.query(`UPDATE account_deletions SET pending_external = $2 WHERE user_id = $1`, [r.user_id, JSON.stringify(left)]);
  }
}

/**
 * After the retention period, removes everything left of a deleted account: its trips (and their payments,
 * refunds, transfers, receipts, parcels and meter readings), the driver row with its permit records, and
 * the user row. Trips the account shared with someone else go too, since they are past retention as well.
 * Run daily (scripts/purge-deleted-accounts.mjs).
 */
export async function purgeExpiredAccounts(db: pg.Pool, now = new Date()): Promise<{ purged: number }> {
  const due = (await db.query(
    `SELECT user_id, driver_id FROM account_deletions WHERE purged_at IS NULL AND retain_until <= $1::date`, [now])).rows;
  for (const d of due) {
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      const trips = (await client.query(
        `SELECT id FROM trips WHERE customer_id = $1 OR driver_id = $2`, [d.user_id, d.driver_id])).rows.map((r) => r.id);
      if (trips.length) {
        for (const sql of [
          `DELETE FROM qc_sales_transactions WHERE trip_id = ANY($1)`,
          `DELETE FROM refunds WHERE trip_id = ANY($1)`,
          `DELETE FROM driver_transfers WHERE trip_id = ANY($1)`,
          `DELETE FROM payments WHERE trip_id = ANY($1)`,
          `DELETE FROM receipts WHERE trip_id = ANY($1)`,
          `DELETE FROM trips WHERE id = ANY($1)`, // parcels, meter_telemetry, trip_locations cascade
        ]) await client.query(sql, [trips]);
      }
      await client.query(`UPDATE refunds SET created_by = NULL WHERE created_by = $1`, [d.user_id]);
      await client.query(`UPDATE vehicles SET verified_by = NULL WHERE verified_by = $1`, [d.user_id]);
      if (d.driver_id) {
        await client.query(`DELETE FROM driver_transfers WHERE driver_id = $1`, [d.driver_id]);
        await client.query(`DELETE FROM trip_locations WHERE driver_id = $1`, [d.driver_id]);
        await client.query(`DELETE FROM qc_sales_transactions WHERE driver_id = $1`, [d.driver_id]);
        const car = (await client.query(`SELECT current_vehicle_id AS id FROM drivers WHERE id = $1`, [d.driver_id])).rows[0]?.id ?? null;
        await client.query(`DELETE FROM drivers WHERE id = $1`, [d.driver_id]); // permits, payout link, shifts cascade
        // The car's owner details go too, unless another driver or a kept trip still points at it.
        if (car) {
          await client.query(
            `DELETE FROM vehicles v WHERE v.id = $1 AND NOT EXISTS (SELECT 1 FROM trips WHERE vehicle_id = v.id)
                AND NOT EXISTS (SELECT 1 FROM drivers WHERE current_vehicle_id = v.id)`, [car]);
        }
      }
      await client.query(`DELETE FROM users WHERE id = $1`, [d.user_id]);
      await client.query(`UPDATE account_deletions SET purged_at = $2 WHERE user_id = $1`, [d.user_id, now]);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  }
  return { purged: due.length };
}

// ----------------------------------------------------------------------------- routes

const ConfirmBody = z.object({
  challenge_id: z.string().uuid(),
  code: z.string().regex(/^\d{6}$/),
  /** Set by the web deletion page (for the records only). */
  source: z.enum(['app', 'web']).default('app'),
});
const CodeBody = z.object({ locale: z.enum(['fr-CA', 'en-CA']).optional() }).default({});
const AdminBody = z.object({
  /** Delete a driver who is still owed money; the amount must then be paid out by hand. */
  ignore_unpaid_payouts: z.boolean().default(false),
});

function mask(dest: string): string {
  if (dest.includes('@')) { const [a, b] = dest.split('@'); return `${a!.slice(0, 1)}•••@${b}`; }
  return `•••${dest.slice(-4)}`;
}

export function registerAccountDeletion(app: FastifyInstance, deps: DeletionDeps) {
  const { db } = deps;

  async function contact(userId: string) {
    const u = (await db.query(`SELECT phone_e164, lower(email) AS email, locale FROM users WHERE id = $1 AND deleted_at IS NULL`, [userId])).rows[0];
    if (!u) return null;
    return u.phone_e164
      ? { channel: 'sms' as const, destination: u.phone_e164 as string, locale: u.locale }
      : u.email ? { channel: 'email' as const, destination: u.email as string, locale: u.locale } : null;
  }

  app.get('/v1/me/deletion', async (req, reply) => {
    const a = requireAuth(req, reply);
    if (!a) return reply;
    const c = await contact(a.userId);
    const blockers = await deletionBlockers(db, a.userId);
    return {
      can_delete: blockers.length === 0,
      blockers,
      confirm_by: c ? { channel: c.channel, destination: mask(c.destination) } : null,
      retention_years: RETENTION_YEARS,
      retain_until_if_deleted_today: retainUntil((deps.now ?? (() => new Date()))()),
    };
  });

  app.post('/v1/me/deletion/code', async (req, reply) => {
    const a = requireAuth(req, reply);
    if (!a) return reply;
    const body = CodeBody.parse(req.body ?? {});
    const c = await contact(a.userId);
    if (!c) return reply.status(409).send({ error: 'no_contact_on_account' });
    const r = await deps.auth.startChallenge(c.channel, c.destination, a.role, body.locale ?? c.locale, req.ip, undefined, { purpose: 'confirm', userId: a.userId });
    if (!r.ok) return reply.status(r.status).send(r.body);
    return reply.status(201).send({
      challenge_id: r.id, channel: c.channel, destination: mask(c.destination), expires_in: deps.auth.codeTtlSeconds,
      ...(deps.auth.exposeCodes ? { dev_code: r.code } : {}),
    });
  });

  app.post('/v1/me/delete', async (req, reply) => {
    const a = requireAuth(req, reply);
    if (!a) return reply;
    const body = ConfirmBody.parse(req.body);
    const c = await contact(a.userId);
    if (!c) return reply.status(409).send({ error: 'no_contact_on_account' });
    // Check blockers before spending the code, so the person can fix them and reuse it.
    const blockers = await deletionBlockers(db, a.userId);
    if (blockers.length) return reply.status(409).send({ error: 'cannot_delete_yet', blockers });

    const ch = await deps.auth.consumeChallenge(body.challenge_id, body.code, { purposes: ['confirm'], userId: a.userId });
    if (!ch.ok) return deps.auth.codeError(reply, ch);
    // The code must have gone to this account's own phone/email, for this app.
    if (ch.destination !== c.destination || ch.app_role !== a.role) return reply.status(400).send({ error: 'wrong_code' });

    const via = ({ rider: 'rider_app', driver: 'driver_app', admin: 'web' } as const satisfies Record<AppRole, string>)[a.role];
    const r = await deleteAccount(deps, a.userId, body.source === 'web' ? 'web' : via);
    if (!r.ok) return 'blockers' in r ? reply.status(409).send({ error: 'cannot_delete_yet', blockers: r.blockers }) : reply.status(404).send({ error: r.error });
    req.log.info({ user: a.userId, driver: r.result.driver_id }, 'account deleted');
    return r.result;
  });

  // Staff: deletion requested by email, phone or the web form when the person can't use the app.
  app.post('/v1/admin/users/:id/delete', async (req, reply) => {
    const a = requireRole(req, reply, 'admin');
    if (!a) return reply;
    if (!isAdminStaff(a)) return reply.status(403).send({ error: 'admin_only' });
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const body = AdminBody.parse(req.body ?? {});
    const r = await deleteAccount(deps, id, 'staff', { processedBy: a.userId, ignoreUnpaidPayouts: body.ignore_unpaid_payouts });
    if (!r.ok) return 'blockers' in r ? reply.status(409).send({ error: 'cannot_delete_yet', blockers: r.blockers }) : reply.status(404).send({ error: r.error });
    req.log.info({ user: id, by: a.userId, ignore_unpaid_payouts: body.ignore_unpaid_payouts }, 'account deleted by staff');
    return r.result;
  });
}
