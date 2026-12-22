import { requireInstanceAdmin } from "@/lib/auth/server";
import Link from "next/link";
import { getAdminOverview } from "@/lib/admin/queries";
import { getProjectsNearLimit } from "@/lib/admin/quota";
import { LocalTime } from "@/components/relative-time";
import { StatusBadge } from "@/components/status-badge";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Stat } from "./stat";

export const dynamic = "force-dynamic";

export default async function AdminOverviewPage() {
  await requireInstanceAdmin();
  const [o, nearLimit] = await Promise.all([getAdminOverview(), getProjectsNearLimit()]);
  const fmt = (n: number) => n.toLocaleString("en-US");
  const failed24h = o.deliveries24h.FAILED ?? 0;

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold tracking-tight">Overview</h1>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Users" value={fmt(o.totals.users)} />
        <Stat label="Projects" value={fmt(o.totals.projects)} />
        <Stat label="Webhooks" value={fmt(o.totals.webhooks)} />
        <Stat label="Channels" value={fmt(o.totals.channels)} />
        <Stat label="Messages (24 h)" value={fmt(o.messages.last24h)} />
        <Stat label="Messages (30 d)" value={fmt(o.messages.last30d)} />
        <Stat
          label="Failed deliveries (24 h)"
          alert={failed24h > 0}
          value={
            <Link href="/admin/deliveries" className="hover:underline">
              {fmt(failed24h)}
            </Link>
          }
        />
        <Stat
          label="Queue"
          value={
            <Badge variant={o.queue === "ok" ? "secondary" : o.queue === "stalled" ? "destructive" : "outline"}>
              {o.queue}
            </Badge>
          }
        />
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Deliveries by status (24 h)</CardTitle>
          <CardDescription>
            <Link href="/admin/deliveries" className="text-primary underline-offset-4 hover:underline">
              Failures by project and channel
            </Link>
          </CardDescription>
        </CardHeader>
        <CardContent>
          {Object.keys(o.deliveries24h).length === 0 ? (
            <p className="text-sm text-muted-foreground">No deliveries in the last 24 hours.</p>
          ) : (
            <dl className="flex flex-wrap gap-x-8 gap-y-2 text-sm">
              {Object.entries(o.deliveries24h).map(([status, count]) => (
                <div key={status}>
                  <dt>
                    <StatusBadge status={status} />
                  </dt>
                  <dd className="text-lg font-semibold">{fmt(count)}</dd>
                </div>
              ))}
            </dl>
          )}
        </CardContent>
      </Card>

      {o.hosted && (
        <div className="grid gap-4 md:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle>Projects per plan</CardTitle>
            </CardHeader>
            <CardContent>
              <dl className="flex flex-wrap gap-x-8 gap-y-2 text-sm">
                {o.hosted.projectsPerPlan.map(({ name: plan, count }) => (
                  <div key={plan}>
                    <dt className="text-muted-foreground">{plan}</dt>
                    <dd className="text-lg font-semibold">{fmt(count)}</dd>
                  </div>
                ))}
              </dl>
            </CardContent>
          </Card>
          <Stat
            label="Paddle events with an error (30 d)"
            alert={o.hosted.paddleErrors30d > 0}
            value={
              <Link href="/admin/paddle-events" className="hover:underline">
                {fmt(o.hosted.paddleErrors30d)}
              </Link>
            }
          />
          <Card className="min-w-0 md:col-span-2">
            <CardHeader>
              <CardTitle>Projects near their message limit</CardTitle>
              <CardDescription>80 % or more of the message quota used in the current usage period.</CardDescription>
            </CardHeader>
            <CardContent>
              {nearLimit.length === 0 ? (
                <p className="text-sm text-muted-foreground">No project is near its limit.</p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Project</TableHead>
                      <TableHead>Plan</TableHead>
                      <TableHead className="text-right">Used / limit</TableHead>
                      <TableHead className="text-right">Share</TableHead>
                      <TableHead>Resets</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {nearLimit.map((p) => (
                      <TableRow key={p.id}>
                        <TableCell className="max-w-64 truncate">
                          <Link href={`/admin/projects/${p.id}`} className="font-medium hover:underline">
                            {p.name}
                          </Link>
                        </TableCell>
                        <TableCell>{p.plan}</TableCell>
                        <TableCell className="text-right tabular-nums">
                          {fmt(p.used)} / {fmt(p.limit)}
                        </TableCell>
                        <TableCell
                          className={`text-right font-medium tabular-nums ${p.ratio >= 1 ? "text-destructive" : "text-warning"}`}
                        >
                          {Math.floor(p.ratio * 100)} %
                        </TableCell>
                        <TableCell><LocalTime date={p.periodEnd} dateOnly /></TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}
