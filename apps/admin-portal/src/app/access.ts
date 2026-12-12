import type { StaffRole } from "@transpo/client";

/**
 * Portal pages each limited staff role sees (the API enforces the same in apps/api/src/staff-access.ts).
 * Roles not listed (super admin, admin, reviewer) see every page.
 */
const PAGES: Partial<Record<StaffRole, string[]>> = {
  finance: ["/", "/trips", "/people", "/drivers", "/driver", "/payments", "/payouts", "/fees", "/quebec", "/password"],
  dispatcher: ["/", "/live", "/trips", "/people", "/drivers", "/driver", "/password"],
};

/** May a staff member with `role` open `href` (query string ignored)? */
export function canOpen(role: StaffRole | null | undefined, href: string): boolean {
  const pages = role ? PAGES[role] : undefined;
  return !pages || pages.includes(href.split("?")[0]!);
}
