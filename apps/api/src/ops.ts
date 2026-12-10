/**
 * Operations checks: one endpoint an uptime monitor can watch for more than "the process answers".
 *
 *   GET /health/ops     (header `x-ops-token: $OPS_TOKEN`, or `?token=`; or a staff admin session)
 *   GET /v1/admin/ops   (staff admin session; same body, always 200, for the portal)
 *
 * Each check is `ok`, `warn` or `fail`. /health/ops answers 503 when any check fails, so a plain
 * HTTP monitor alerts on it; warnings show in the body and the portal but don't page anyone.
 *
 * Checks need no outside account: database latency, migrations applied, trips stuck in dispatch or
 * in a ride, Quebec sales transactions close to Revenu Québec's 48-hour limit, failed payments and
 * driver transfers, background jobs that stopped running, and the API's own 5xx rate.
 */
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { requireRole } from './auth';

export type CheckStatus = 'ok' | 'warn' | 'fail';
export interface OpsCheck { name: string; status: CheckStatus; value: number | string | null; detail?: string }
export interface OpsReport { ok: boolean; status: CheckStatus; at: string; checks: OpsCheck[] }

export interface OpsOptions {
  /** Shared secret for /health/ops. Without it, only an admin session can read the checks. */
  token?: string;
  /** Folder of migration files, to spot a deploy that skipped `migrate`. Skipped when missing. */
  migrationsDir?: string;
  now?: () => Date;
}

/** Thresholds. Kept here so the docs and the code say the same thing. */
export const OPS_LIMITS = {
  dbWarnMs: 250, dbFailMs: 2_000,
  /** A ride request should be matched or marked unfulfilled within minutes. */
  dispatchStuckMin: 15,
  /** A ride or delivery still running after this long was probably never ended. */
  tripStuckHours: 6,
  /** Revenu Québec allows 48 hours to transmit; warn early, fail with a day's margin left. */
  qcWarnHours: 6, qcFailHours: 24,
  /** Server errors in the last 15 minutes. */
  errorsWarn: 5, errorsFail: 50,
} as const;

/** Heartbeats of background jobs (in memory: each API instance reports its own). */
export class JobBeats {
  private last = new Map<string, { at: number; every: number; error?: string }>();
  /** Declares a job and how often it should succeed. */
  expect(name: string, everyMs: number) { if (!this.last.has(name)) this.last.set(name, { at: Date.now(), every: everyMs }); }
  ok(name: string) { const j = this.last.get(name); if (j) { j.at = Date.now(); delete j.error; } }
  failed(name: string, e: unknown) { const j = this.last.get(name); if (j) j.error = e instanceof Error ? e.message : String(e); }
  checks(now: number): OpsCheck[] {
    return [...this.last].map(([name, j]) => {
      const ageMin = Math.round((now - j.at) / 60_000);
      // One missed run is a warning; three is a failure.
      const status: CheckStatus = now - j.at > 3 * j.every ? 'fail' : now - j.at > 1.5 * j.every || j.error ? 'warn' : 'ok';
      return { name: `job:${name}`, status, value: ageMin, detail: j.error ? `last error: ${j.error}` : `minutes since last success` };
    });
  }
}

/** Rolling count of 5xx responses (15 minutes, one-minute buckets). */
class ErrorWindow {
  private buckets = new Map<number, number>();
  hit(now = Date.now()) {
    const m = Math.floor(now / 60_000);
    this.buckets.set(m, (this.buckets.get(m) ?? 0) + 1);
    for (const k of this.buckets.keys()) if (k <= m - 15) this.buckets.delete(k);
  }
  count(now = Date.now()) {
    const m = Math.floor(now / 60_000);
    let n = 0;
    for (const [k, v] of this.buckets) if (k > m - 15) n += v;
    return n;
  }
}

const level = (v: number, warn: number, fail: number): CheckStatus => (v >= fail ? 'fail' : v >= warn ? 'warn' : 'ok');
const worst = (a: CheckStatus, b: CheckStatus): CheckStatus =>
  a === 'fail' || b === 'fail' ? 'fail' : a === 'warn' || b === 'warn' ? 'warn' : 'ok';

function safeEqual(a: string, b: string) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function opsOptionsFromEnv(env: NodeJS.ProcessEnv): OpsOptions {
  return { token: env.OPS_TOKEN || undefined, migrationsDir: env.MIGRATIONS_DIR || join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'db', 'migrations') };
}

export function registerOps(app: FastifyInstance, db: pg.Pool, opts: OpsOptions = {}) {
  const beats = new JobBeats();
  const errors = new ErrorWindow();
  const now = opts.now ?? (() => new Date());

  app.addHook('onResponse', async (_req, reply) => { if (reply.statusCode >= 500) errors.hit(); });

  let migrationFiles: string[] | null = null;
  try {
    if (opts.migrationsDir) migrationFiles = readdirSync(opts.migrationsDir).filter((f) => f.endsWith('.sql')).sort();
  } catch { migrationFiles = null; }

  async function report(): Promise<OpsReport> {
    const at = now();
    const checks: OpsCheck[] = [];
    const t0 = Date.now();
    try {
      await db.query('SELECT 1');
    } catch (e) {
      checks.push({ name: 'database', status: 'fail', value: null, detail: (e as Error).message });
      return { ok: false, status: 'fail', at: at.toISOString(), checks };
    }
    const ms = Date.now() - t0;
    checks.push({ name: 'database', status: level(ms, OPS_LIMITS.dbWarnMs, OPS_LIMITS.dbFailMs), value: ms, detail: 'ms for SELECT 1' });

    if (migrationFiles) {
      const { rows } = await db.query<{ name: string }>(`SELECT name FROM schema_migrations`).catch(() => ({ rows: [] as { name: string }[] }));
      const applied = new Set(rows.map((r) => r.name));
      const missing = migrationFiles.filter((f) => !applied.has(f));
      checks.push({
        name: 'migrations', status: missing.length ? 'fail' : 'ok', value: missing.length,
        detail: missing.length ? `not applied: ${missing.join(', ')}` : `${applied.size} applied`,
      });
    }

    const { rows: [t] } = await db.query<{ dispatch: number; running: number }>(
      `SELECT count(*) FILTER (WHERE status = 'requested' AND scheduled_for IS NULL
                                 AND requested_at < $1::timestamptz - make_interval(mins => $2))::int AS dispatch,
              count(*) FILTER (WHERE status IN ('matched', 'arrived', 'in_progress', 'picked_up')
                                 AND coalesce(started_at, requested_at) < $1::timestamptz - make_interval(hours => $3))::int AS running
         FROM trips
        WHERE status IN ('requested', 'matched', 'arrived', 'in_progress', 'picked_up')`,
      [at, OPS_LIMITS.dispatchStuckMin, OPS_LIMITS.tripStuckHours]);
    // A trip stuck in dispatch means the dispatcher stopped: riders are waiting on nothing.
    checks.push({ name: 'trips_stuck_in_dispatch', status: t!.dispatch ? 'fail' : 'ok', value: t!.dispatch,
      detail: `requests older than ${OPS_LIMITS.dispatchStuckMin} min still unmatched` });
    checks.push({ name: 'trips_running_too_long', status: t!.running ? 'warn' : 'ok', value: t!.running,
      detail: `trips open for more than ${OPS_LIMITS.tripStuckHours} h (see portal → Trajets)` });

    const { rows: [q] } = await db.query<{ n: number; oldest_h: number | null }>(
      `SELECT count(*)::int AS n, extract(epoch FROM $1::timestamptz - min(created_at)) / 3600 AS oldest_h
         FROM qc_sales_transactions WHERE status <> 'transmitted'`, [at]).catch(() => ({ rows: [{ n: 0, oldest_h: null }] }));
    const oldest = q!.oldest_h == null ? 0 : Number(q!.oldest_h);
    checks.push({ name: 'quebec_sales_pending', status: q!.n ? level(oldest, OPS_LIMITS.qcWarnHours, OPS_LIMITS.qcFailHours) : 'ok',
      value: q!.n, detail: q!.n ? `oldest waiting ${oldest.toFixed(1)} h (Revenu Québec limit: 48 h)` : 'none waiting' });

    const { rows: [p] } = await db.query<{ payments: number; transfers: number }>(
      `SELECT (SELECT count(*) FROM payments WHERE status = 'failed' AND updated_at > $1::timestamptz - interval '24 hours')::int AS payments,
              (SELECT count(*) FROM driver_transfers WHERE status = 'failed')::int AS transfers`, [at])
      .catch(() => ({ rows: [{ payments: 0, transfers: 0 }] }));
    checks.push({ name: 'payments_failed_24h', status: p!.payments ? 'warn' : 'ok', value: p!.payments, detail: 'declined or failed charges (portal → Paiements)' });
    checks.push({ name: 'driver_transfers_failed', status: p!.transfers ? 'warn' : 'ok', value: p!.transfers, detail: 'driver payouts that Stripe refused' });

    const e = errors.count(at.getTime());
    checks.push({ name: 'server_errors_15min', status: level(e, OPS_LIMITS.errorsWarn, OPS_LIMITS.errorsFail), value: e, detail: '5xx responses, this instance' });

    // Test phones sign in with a fixed code (auth.ts AUTH_TEST_PHONES): fine for a closed pilot, never for real users.
    const testPhones = (process.env.AUTH_TEST_PHONES ?? '').split(',').filter((x) => x.trim()).length;
    checks.push({ name: 'test_sign_in_phones', status: testPhones ? 'warn' : 'ok', value: testPhones,
      detail: 'phones that sign in with code 123456 and no SMS (AUTH_TEST_PHONES); remove before real users' });

    checks.push(...beats.checks(at.getTime()));
    const status = checks.reduce<CheckStatus>((s, c) => worst(s, c.status), 'ok');
    return { ok: status !== 'fail', status, at: at.toISOString(), checks };
  }

  const tokenOk = (req: FastifyRequest) => {
    if (!opts.token) return false;
    const given = (req.headers['x-ops-token'] as string | undefined) ?? (req.query as { token?: string })?.token;
    return typeof given === 'string' && safeEqual(given, opts.token);
  };

  app.get('/health/ops', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!tokenOk(req) && !requireRole(req, reply, 'admin')) return reply;
    const r = await report();
    return reply.status(r.ok ? 200 : 503).send(r);
  });

  app.get('/v1/admin/ops', async (req, reply) => {
    if (!requireRole(req, reply, 'admin')) return reply;
    return report();
  });

  return { beats, report };
}
