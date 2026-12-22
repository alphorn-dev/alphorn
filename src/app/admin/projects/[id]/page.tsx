import Link from "next/link";
import { notFound } from "next/navigation";
import { requireInstanceAdmin } from "@/lib/auth/server";
import { getProjectDetail } from "@/lib/admin/queries";
import { formatDate } from "@/lib/format-date";
import { LocalTime } from "@/components/relative-time";
import { BreadcrumbLabel } from "@/components/breadcrumbs";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { OverrideForm } from "./override-form";
import { PlanForm } from "./plan-form";

export const dynamic = "force-dynamic";

const limit = (n: number | null) => (n === null ? "Unlimited" : n.toLocaleString("en-US"));

export default async function AdminProjectPage({ params }: { params: Promise<{ id: string }> }) {
  await requireInstanceAdmin();
  const { id } = await params;
  const project = await getProjectDetail(id);
  if (!project) notFound();
  const { billing } = project;
  // The UTC day a manual plan ends on (YYYY-MM-DD). Never applies to a Paddle-managed row (effectivePlan).
  const endsOn =
    billing && !billing.subscription.paddleManaged
      ? (billing.subscription.manualPlanExpiresAt?.toISOString().slice(0, 10) ?? "")
      : "";
  // Past its end date, before the hourly job (src/worker/plan-expiry.ts) has written free: already free.
  const expired = !!endsOn && billing?.subscription.effectivePlan !== billing?.subscription.plan;

  return (
    <div className="space-y-6">
      <BreadcrumbLabel segment={project.id} label={project.name} />
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{project.name}</h1>
        <p className="text-sm text-muted-foreground">
          {project.slug ?? "no slug"} · <span className="font-mono">{project.id}</span> · created{" "}
          <LocalTime date={project.createdAt} dateOnly /> ·{" "}
          <Link href={`/admin/log?target=project:${project.id}`} className="hover:text-foreground hover:underline">
            Admin actions
          </Link>
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Usage</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="grid gap-4 text-sm sm:grid-cols-4">
            <div><dt className="text-muted-foreground">Messages (24 h)</dt><dd className="text-lg font-semibold">{project.usage.last24h.toLocaleString("en-US")}</dd></div>
            <div><dt className="text-muted-foreground">Messages (30 d)</dt><dd className="text-lg font-semibold">{project.usage.last30d.toLocaleString("en-US")}</dd></div>
            <div><dt className="text-muted-foreground">Webhooks</dt><dd className="text-lg font-semibold">{project.counts.webhooks}</dd></div>
            <div><dt className="text-muted-foreground">Channels</dt><dd className="text-lg font-semibold">{project.counts.channels}</dd></div>
          </dl>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Members</CardTitle>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Email</TableHead>
                <TableHead>Role</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {project.members.map((m) => (
                <TableRow key={m.userId}>
                  <TableCell>
                    <Link href={`/admin/users/${m.userId}`} className="font-medium hover:underline">
                      {m.name}
                    </Link>
                  </TableCell>
                  <TableCell>{m.email}</TableCell>
                  <TableCell>{m.role}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {billing && (
        <>
          <Card>
            <CardHeader>
              <CardTitle>Plan</CardTitle>
              <CardDescription>
                {billing.subscription.paddleManaged
                  ? "Managed by Paddle: the plan cannot be changed here."
                  : "No Paddle subscription: the plan can be set manually."}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <Badge>{billing.subscription.effectivePlan}</Badge>
                {expired && <Badge variant="destructive">{billing.subscription.plan} expired</Badge>}
                <Badge variant="secondary">{billing.subscription.status}</Badge>
                {billing.subscription.currentPeriodEnd && (
                  <span className="text-muted-foreground">
                    period ends <LocalTime date={billing.subscription.currentPeriodEnd} dateOnly />
                  </span>
                )}
                {/* Parsed as local midnight, so every server timezone shows that same calendar day. */}
                {endsOn && (
                  <span className="text-muted-foreground">
                    {expired ? "ended" : "ends"} {formatDate(`${endsOn}T00:00:00`)} (UTC)
                  </span>
                )}
              </div>
              {!billing.subscription.paddleManaged && (
                <PlanForm
                  orgId={project.id}
                  plan={billing.subscription.plan}
                  expiresOn={endsOn}
                />
              )}
              <dl className="grid gap-4 text-sm sm:grid-cols-4">
                <div><dt className="text-muted-foreground">Effective messages</dt><dd className="font-semibold">{limit(billing.limits.messages)}</dd></div>
                <div><dt className="text-muted-foreground">Effective webhooks</dt><dd className="font-semibold">{limit(billing.limits.webhooks)}</dd></div>
                <div><dt className="text-muted-foreground">Effective channels</dt><dd className="font-semibold">{limit(billing.limits.channels)}</dd></div>
                <div><dt className="text-muted-foreground">Retention</dt><dd className="font-semibold">{billing.limits.retentionDays === null ? "Forever" : `${billing.limits.retentionDays} days`}</dd></div>
              </dl>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Limit overrides</CardTitle>
            </CardHeader>
            <CardContent>
              <OverrideForm
                orgId={project.id}
                initial={{
                  overrideMessageLimit: billing.subscription.overrideMessageLimit,
                  overrideWebhookLimit: billing.subscription.overrideWebhookLimit,
                  overrideChannelLimit: billing.subscription.overrideChannelLimit,
                  overrideRetentionDays: billing.subscription.overrideRetentionDays,
                }}
                defaults={{
                  overrideMessageLimit: billing.planDefaults.messages,
                  overrideWebhookLimit: billing.planDefaults.webhooks,
                  overrideChannelLimit: billing.planDefaults.channels,
                  overrideRetentionDays: billing.planDefaults.retentionDays,
                }}
              />
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Subscription events</CardTitle>
            </CardHeader>
            <CardContent className="overflow-x-auto">
              {billing.events.length === 0 ? (
                <p className="text-sm text-muted-foreground">No events.</p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Time</TableHead>
                      <TableHead>Type</TableHead>
                      <TableHead>Plan</TableHead>
                      <TableHead>Status</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {billing.events.map((ev) => (
                      <TableRow key={ev.id}>
                        <TableCell className="whitespace-nowrap"><LocalTime date={ev.occurredAt} /></TableCell>
                        <TableCell>{ev.type}</TableCell>
                        <TableCell>{ev.fromPlan || ev.toPlan ? `${ev.fromPlan ?? "-"} → ${ev.toPlan ?? "-"}` : ""}</TableCell>
                        <TableCell>{ev.fromStatus || ev.toStatus ? `${ev.fromStatus ?? "-"} → ${ev.toStatus ?? "-"}` : ""}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
