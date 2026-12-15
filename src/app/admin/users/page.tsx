import { requireInstanceAdmin } from "@/lib/auth/server";
import { LIST_LIMIT, searchUsers, searchTermSchema } from "@/lib/admin/queries";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { UsersTable } from "./users-table";

export const dynamic = "force-dynamic";

export default async function AdminUsersPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string }>;
}) {
  await requireInstanceAdmin();
  const q = searchTermSchema.parse((await searchParams).q);
  const users = await searchUsers(q);

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold tracking-tight">Users</h1>
      <form className="flex max-w-md gap-2">
        <Input name="q" defaultValue={q} placeholder="Search by email, name or id" autoFocus />
        <Button type="submit">Search</Button>
      </form>
      <UsersTable rows={users} />
      {users.length === LIST_LIMIT && (
        <p className="text-sm text-muted-foreground">Showing the newest {LIST_LIMIT}. Search to narrow.</p>
      )}
    </div>
  );
}
