"use server";

import { requireInstanceAdmin } from "@/lib/auth/server";
import { getAdminLogPage } from "@/lib/admin/admin-log";

export async function loadAdminLog(input: Parameters<typeof getAdminLogPage>[0]) {
  await requireInstanceAdmin();
  return getAdminLogPage(input);
}
