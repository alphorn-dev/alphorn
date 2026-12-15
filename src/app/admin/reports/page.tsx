import { requireInstanceAdmin } from "@/lib/auth/server";
import { getAdminReports, reportRangeSchema, type ReportRange } from "@/lib/admin/reports";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { SegmentedNav } from "../segmented-nav";
import { Stat } from "../stat";
import { CategoryChart, TimeSeriesChart, type Series } from "./reports-charts";
import { TopProjectsTable } from "./top-projects-table";

export const dynamic = "force-dynamic";

// `span` labels the range tiles: the buckets cover 30 days, 13 Monday weeks or 12 calendar months.
const RANGES: { value: ReportRange; label: string; span: string; description: string }[] = [
  { value: "30d", label: "30d", span: "30 days", description: "the last 30 days, per day" },
  { value: "90d", label: "90d", span: "13 weeks", description: "the last 13 weeks, per week" },
  { value: "12m", label: "12m", span: "12 months", description: "the last 12 months, per month" },
];
const DEFAULT_RANGE: ReportRange = "90d";

const fmt = (n: number) => n.toLocaleString("en-US");

const PALETTE = ["var(--chart-1)", "var(--chart-2)", "var(--chart-3)", "var(--chart-4)", "var(--chart-5)"];

/**
 * Series with chart-1..5 colors in order, for keys only known from the data. Lives here, not in
 * the "use client" chart module: a server component cannot call a function exported from there.
 */
function paletteSeries(keys: string[]): Series[] {
  return keys.map((key, i) => ({ key, label: key, color: PALETTE[i % PALETTE.length] }));
}

function ChartCard({ title, description, children }: { title: string; description?: string; children: React.ReactNode }) {
  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        {description && <CardDescription>{description}</CardDescription>}
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-4">
      <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
      {children}
    </section>
  );
}

export default async function AdminReportsPage({ searchParams }: { searchParams: Promise<{ range?: string }> }) {
  await requireInstanceAdmin();
  const range = reportRangeSchema.parse((await searchParams).range);
  const r = await getAdminReports(range);
  const period = RANGES.find((p) => p.value === range)!;
  const unit = r.unit;
  const per = unit === "day" ? "per day" : unit === "week" ? "per week (weeks start on Monday, UTC)" : "per month (UTC)";

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Reports</h1>
          <p className="mt-1 text-sm text-muted-foreground">Activity across all projects over {period.description}.</p>
        </div>
        <SegmentedNav
          label="Time period"
          items={RANGES.map((p) => ({
            href: p.value === DEFAULT_RANGE ? "/admin/reports" : `/admin/reports?range=${p.value}`,
            label: p.label,
            current: p.value === range,
          }))}
        />
      </div>

      {r.billing && (
        <p className="text-sm text-muted-foreground">
          On this hosted instance message counters are kept for about two months and deliveries only as long as each
          project&apos;s retention, so older buckets are incomplete.
        </p>
      )}

      <Section title="Totals">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Stat label="Users" value={fmt(r.totals.users)} />
          <Stat label={`New users (${period.span})`} value={fmt(r.totals.newUsers)} />
          <Stat
            label="Users with a second factor"
            value={
              <>
                {fmt(r.totals.usersWithTwoFactor)}
                {r.totals.users > 0 && (
                  <span className="ml-2 text-sm font-normal text-muted-foreground">
                    {Math.round((r.totals.usersWithTwoFactor / r.totals.users) * 100)}%
                  </span>
                )}
              </>
            }
          />
          <Stat label="Projects" value={fmt(r.totals.projects)} />
          <Stat label="Webhooks" value={fmt(r.totals.webhooks)} />
          <Stat label="Channels" value={fmt(r.totals.channels)} />
          <Stat label={`Messages (${period.span})`} value={fmt(r.totals.messages)} />
          <Stat label={`Deliveries (${period.span})`} value={fmt(r.totals.deliveries)} />
        </div>
      </Section>

      <Section title="Growth">
        <div className="grid gap-4 lg:grid-cols-2">
          <ChartCard title="Total users" description="Registered users at the end of each period.">
            <TimeSeriesChart
              title="Total users"
              kind="area"
              unit={unit}
              data={r.totalUsers}
              series={[{ key: "users", label: "Users", color: "var(--chart-1)" }]}
            />
          </ChartCard>
          <ChartCard title="Registrations" description={`New users ${per}.`}>
            <TimeSeriesChart
              title="Registrations"
              unit={unit}
              data={r.growth}
              series={[{ key: "users", label: "New users", color: "var(--chart-1)" }]}
            />
          </ChartCard>
          <ChartCard title="New projects" description={`Projects created ${per}.`}>
            <TimeSeriesChart
              title="New projects"
              unit={unit}
              data={r.growth}
              series={[{ key: "projects", label: "New projects", color: "var(--chart-2)" }]}
            />
          </ChartCard>
          <ChartCard title="New webhooks" description={`Webhooks created ${per}, including ones deleted since.`}>
            <TimeSeriesChart
              title="New webhooks"
              unit={unit}
              data={r.growth}
              series={[{ key: "webhooks", label: "New webhooks", color: "var(--chart-3)" }]}
            />
          </ChartCard>
          <ChartCard title="New channels" description={`Channels created ${per}, including ones deleted since.`}>
            <TimeSeriesChart
              title="New channels"
              unit={unit}
              data={r.growth}
              series={[{ key: "channels", label: "New channels", color: "var(--chart-4)" }]}
            />
          </ChartCard>
        </div>
      </Section>

      <Section title="Activity">
        <div className="grid gap-4 lg:grid-cols-2">
          <ChartCard title="Messages" description={`Messages received ${per}.`}>
            <TimeSeriesChart
              title="Messages"
              unit={unit}
              data={r.messages}
              series={[{ key: "count", label: "Messages", color: "var(--chart-1)" }]}
            />
          </ChartCard>
          <ChartCard title="Deliveries" description={`Deliveries created ${per}, by status.`}>
            <TimeSeriesChart
              title="Deliveries by status"
              unit={unit}
              data={r.deliveries}
              series={[
                { key: "delivered", label: "Delivered", color: "var(--success)" },
                { key: "failed", label: "Failed", color: "var(--destructive)" },
                { key: "other", label: "Pending or stale", color: "var(--muted-foreground)" },
              ]}
            />
          </ChartCard>
        </div>
      </Section>

      <Section title="Distribution">
        <div className="grid gap-4 lg:grid-cols-2">
          <ChartCard title="Channels by type">
            <CategoryChart title="Channels by type" label="Channels" data={r.channelsByType} />
          </ChartCard>
          <ChartCard title="Webhooks by extraction" description="Extraction mode, and the chosen source for auto.">
            <CategoryChart title="Webhooks by extraction" label="Webhooks" data={r.webhooksByExtraction} />
          </ChartCard>
          <ChartCard title="Projects by number of webhooks">
            <CategoryChart
              title="Projects by number of webhooks"
              label="Projects"
              color="var(--chart-1)"
              data={r.projectsByWebhookCount}
            />
          </ChartCard>
        </div>
      </Section>

      {r.billing && (
        <Section title="Billing">
          <div className="grid gap-4 lg:grid-cols-2">
            <ChartCard title="Projects per plan">
              <CategoryChart title="Projects per plan" label="Projects" data={r.billing.projectsPerPlan} />
            </ChartCard>
            <ChartCard title="Subscription events" description={`Subscription changes ${per}, by type.`}>
              {r.billing.events.types.length === 0 ? (
                <p className="flex h-[200px] items-center justify-center text-sm text-muted-foreground">
                  No subscription changes in this period.
                </p>
              ) : (
                <TimeSeriesChart
                  title="Subscription events"
                  unit={unit}
                  data={r.billing.events.data}
                  series={paletteSeries(r.billing.events.types)}
                />
              )}
            </ChartCard>
          </div>
        </Section>
      )}

      <Section title="Top projects">
        <ChartCard title="Most messages" description="The 10 projects with the most messages in this period.">
          <TopProjectsTable rows={r.topProjects} />
        </ChartCard>
      </Section>
    </div>
  );
}
