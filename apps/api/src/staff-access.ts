/**
 * What each staff role may do in the admin portal API (/v1/admin/...). Checked for every admin request
 * in routes.ts, before the route's own checks (super admin for staff, admin for settings and accounts).
 *
 *   super_admin  everything, and the only role that manages staff and their passwords
 *   admin        everything except staff
 *   reviewer     reads everything; reviews driver documents and cars (the routes' own checks apply)
 *   finance      accountant: reads trips, riders, drivers, payments and reports; refunds, payout and
 *                Revenu Québec retries, driver tax settings, notes on drivers, ride reports. Never driver documents, dispatch or settings.
 *   dispatcher   répartition: reads trips, riders, drivers, the live map; assigns, re-dispatches and
 *                cancels trips; notes on drivers; follows up vehicle defect reports and ride reports. Never money reports, driver earnings, documents or settings.
 */
import type { StaffRole } from './auth';

type Rule = { method: string; path: RegExp };
const r = (method: string, path: string): Rule => ({ method, path: new RegExp(`^${path.replace(/:[a-z]+/g, '[^/]+')}$`) });

/** Reads no limited role may make: identity documents of drivers. */
const PRIVATE_READS = [r('GET', '/v1/admin/permits/:id/document')];

const LIMITED: Partial<Record<StaffRole, { deniedReads: Rule[]; writes: Rule[] }>> = {
  finance: {
    deniedReads: [...PRIVATE_READS, r('GET', '/v1/admin/trips/:id/candidates'), r('GET', '/v1/admin/live')],
    writes: [
      r('POST', '/v1/admin/trips/:id/refunds'),
      r('POST', '/v1/admin/payouts/retry'),
      r('POST', '/v1/admin/quebec/billing/retry'),
      r('PUT', '/v1/admin/drivers/:id/tax-remitter'),
      r('POST', '/v1/admin/drivers/:id/notes'),
      r('PATCH', '/v1/admin/trip-reports/:id'),
    ],
  },
  dispatcher: {
    deniedReads: [
      ...PRIVATE_READS,
      r('GET', '/v1/admin/reports/payouts'), r('GET', '/v1/admin/reports/platform-fees'),
      r('GET', '/v1/admin/quebec/billing'), r('GET', '/v1/admin/quebec/reports/:kind'),
      r('GET', '/v1/admin/trips/:id/payments'), r('GET', '/v1/admin/settings/changes'),
      r('GET', '/v1/admin/business-accounts/:id/invoice'),
      r('GET', '/v1/admin/accounting/.*'),
    ],
    writes: [
      r('POST', '/v1/admin/trips/:id/assign'), r('POST', '/v1/admin/trips/:id/redispatch'), r('POST', '/v1/admin/trips/:id/cancel'),
      r('POST', '/v1/admin/drivers/:id/notes'), r('POST', '/v1/admin/inspections/:id/review'), r('PATCH', '/v1/admin/trip-reports/:id'),
      // Booked rides: book for a rider, change the time, pick the driver ahead, dispatch now.
      r('POST', '/v1/admin/scheduled'), r('PATCH', '/v1/admin/scheduled/:id'),
      r('POST', '/v1/admin/scheduled/:id/preassign'), r('POST', '/v1/admin/scheduled/:id/dispatch-now'),
    ],
  },
};

/** True when a staff member with `role` may call `method path` (path without the query string). */
export function staffMay(role: StaffRole | undefined, method: string, path: string): boolean {
  const limits = role ? LIMITED[role] : undefined;
  if (!limits) return true;
  const hit = (rules: Rule[]) => rules.some((x) => x.method === method && x.path.test(path));
  if (method === 'GET' || method === 'HEAD') return !hit(limits.deniedReads);
  return hit(limits.writes);
}
