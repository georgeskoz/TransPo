import { adminClient } from "../api";

/**
 * Approves a driver. When their documents aren't all reviewed, a super admin is offered "approve anyway as a
 * test driver" (confirm box); everyone else, or a super admin who says no, gets the documents_not_reviewed error.
 * Resolves "approved" or "test".
 */
export async function approveDriver(id: string, confirmTest: () => boolean): Promise<"approved" | "test"> {
  const api = adminClient();
  try {
    await api.admin.setDriverStatus(id, "approved");
    return "approved";
  } catch (e) {
    if ((e as { code?: string }).code !== "documents_not_reviewed") throw e;
    const session = await Promise.resolve(api.auth.restore()).catch(() => null);
    if (session?.user.staff_role !== "super_admin" || !confirmTest()) throw e;
    await api.admin.setDriverStatus(id, "approved", undefined, true);
    return "test";
  }
}
