import { requireInstanceAdmin } from "@/lib/auth/server";
import { deliveryRangeSchema, getDeliveryFailures, type DeliveryRange } from "@/lib/admin/deliveries";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { SegmentedNav } from "../segmented-nav";
import { Stat } from "../stat";
import { FailingChannelsTable, FailingTypesTable } from "./failure-tables";

export const dynamic = "force-dynamic";

const RANGES: { value: DeliveryRange; label: string }[] = [
  { value: "24h", label: "24h" },
  { value: "7d", label: "7d" },
];

const fmt = (n: number) => n.toLocaleString("en-US");

export default async function AdminDeliveriesPage({ searchParams }: { searchParams: Promise<{ range?: string }> }) {
  await requireInstanceAdmin();
  const range = deliveryRangeSchema.parse((await searchParams).range);
  const { summary: s, byChannel, byType } = await getDeliveryFailures(range);
  const period = range === "24h" ? "the last 24 hours" : "the last 7 days";

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Delivery failures</h1>
          <p className="mt-1 text-sm text-muted-foreground">Deliveries created in {period}, across all projects.</p>
        </div>
        <SegmentedNav
          label="Time period"
          items={RANGES.map((p) => ({
            href: p.value === "24h" ? "/admin/deliveries" : `/admin/deliveries?range=${p.value}`,
            label: p.label,
            current: p.value === range,
          }))}
        />
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Stat label="Deliveries" value={fmt(s.total)} />
        <Stat label="Delivered" value={fmt(s.delivered)} />
        <Stat label="Failed" value={fmt(s.failed)} alert={s.failed > 0} />
        <Stat label="Failure rate" value={s.total === 0 ? "0%" : `${((s.failed / s.total) * 100).toFixed(1)}%`} />
        <Stat label="Pending or processing > 15 min" value={fmt(s.stuck)} alert={s.stuck > 0} />
        <Stat label="Never picked up (stale)" value={fmt(s.stale)} alert={s.stale > 0} />
      </div>

      <Card className="min-w-0">
        <CardHeader>
          <CardTitle>By channel</CardTitle>
          <CardDescription>Channels with at least one failed delivery, most failures first (top 100).</CardDescription>
        </CardHeader>
        <CardContent>
          <FailingChannelsTable rows={byChannel} />
        </CardContent>
      </Card>

      <Card className="min-w-0">
        <CardHeader>
          <CardTitle>By channel type</CardTitle>
          <CardDescription>Totals count only the channels that failed in this period.</CardDescription>
        </CardHeader>
        <CardContent>
          <FailingTypesTable rows={byType} />
        </CardContent>
      </Card>
    </div>
  );
}
