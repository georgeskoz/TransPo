import type { StaffRole } from "@transpo/client";

/**
 * Portal pages each limited staff role sees (the API enforces the same in apps/api/src/staff-access.ts).
 * Roles not listed (super admin, admin, reviewer) see every page.
 */
const PAGES: Partial<Record<StaffRole, string[]>> = {
  finance: ["/", "/accounting", "/trips", "/people", "/ratings", "/reports", "/drivers", "/driver", "/payments", "/payouts", "/fees", "/quebec", "/business", "/promos", "/password"],
  dispatcher: ["/", "/live", "/trips", "/scheduled", "/people", "/ratings", "/reports", "/drivers", "/driver", "/inspections", "/password"],
};

/** Pages only some roles open: accounting is for finance staff, admins and super admins. */
const ONLY: Record<string, StaffRole[]> = { "/accounting": ["super_admin", "admin", "finance"] };

/** May a staff member with `role` open `href` (query string ignored)? */
export function canOpen(role: StaffRole | null | undefined, href: string): boolean {
  const path = href.split("?")[0]!;
  if (ONLY[path] && !(role && ONLY[path].includes(role))) return false;
  const pages = role ? PAGES[role] : undefined;
  return !pages || pages.includes(path);
}
