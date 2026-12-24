import Link from "next/link";
import { notFound } from "next/navigation";
import { requireInstanceAdmin } from "@/lib/auth/server";
import { isInstanceAdmin } from "@/lib/auth/instance-admin";
import { getUserDetail } from "@/lib/admin/queries";
import { LocalTime } from "@/components/relative-time";
import { BreadcrumbLabel } from "@/components/breadcrumbs";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { UserActions } from "./user-actions";

export const dynamic = "force-dynamic";

export default async function AdminUserPage({ params }: { params: Promise<{ id: string }> }) {
  const { session } = await requireInstanceAdmin();
  const { id } = await params;
  const user = await getUserDetail(id);
  if (!user) notFound();
  // Same rule as lockUser, which refuses these anyway: never yourself or a listed instance admin.
  const canLock = user.id !== session.user.id && !isInstanceAdmin(user);

  return (
    <div className="space-y-6">
      <BreadcrumbLabel segment={user.id} label={user.name} />
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-semibold tracking-tight">{user.name}</h1>
          {user.disabledAt && <Badge variant="destructive">Locked since <LocalTime date={user.disabledAt} dateOnly /></Badge>}
        </div>
        <p className="text-sm text-muted-foreground">
          {user.email} · <span className="font-mono">{user.id}</span> ·{" "}
          <Link href={`/admin/log?target=user:${user.id}`} className="hover:text-foreground hover:underline">
            Admin actions
          </Link>
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Account</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <dl className="grid gap-4 text-sm sm:grid-cols-5">
            <div><dt className="text-muted-foreground">Email verified</dt><dd className="font-semibold">{user.emailVerified ? "Yes" : "No"}</dd></div>
            <div><dt className="text-muted-foreground">Authenticator app</dt><dd className="font-semibold">{user.twoFactorEnabled ? "Yes" : "No"}</dd></div>
            <div><dt className="text-muted-foreground">Passkeys</dt><dd className="font-semibold">{user.passkeys}</dd></div>
            <div><dt className="text-muted-foreground">Active sessions</dt><dd className="font-semibold">{user.activeSessions}</dd></div>
            <div><dt className="text-muted-foreground">Created</dt><dd className="font-semibold"><LocalTime date={user.createdAt} dateOnly /></dd></div>
          </dl>
          <UserActions userId={user.id} emailVerified={user.emailVerified} locked={!!user.disabledAt} canLock={canLock} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Projects</CardTitle>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          {user.memberships.length === 0 ? (
            <p className="text-sm text-muted-foreground">No project memberships.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Project</TableHead>
                  <TableHead>Role</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {user.memberships.map((m) => (
                  <TableRow key={m.organizationId}>
                    <TableCell>
                      <Link href={`/admin/projects/${m.organizationId}`} className="font-medium hover:underline">
                        {m.name}
                      </Link>
                    </TableCell>
                    <TableCell>{m.role}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
