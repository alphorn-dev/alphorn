import { requireInstanceAdmin } from "@/lib/auth/server";
import { adminLogFilterSchema, getAdminLogPage } from "@/lib/admin/admin-log";
import { AdminLog } from "./admin-log";

export const dynamic = "force-dynamic";

export default async function AdminLogPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  await requireInstanceAdmin();
  const filters = adminLogFilterSchema.parse(await searchParams);
  const first = await getAdminLogPage(filters);

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Admin log</h1>
        <p className="mt-1 text-sm text-muted-foreground">What instance admins changed, across all projects and users.</p>
      </div>
      {/* Keyed by the filters: a filter change starts a fresh list. */}
      <AdminLog key={`${filters.action}|${filters.target}`} filters={filters} initial={first} />
    </div>
  );
}
