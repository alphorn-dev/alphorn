"use client";

import { Area, AreaChart, Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import { formatChartDate, formatChartMonth } from "@/lib/format-date";
import type { BucketUnit } from "@/lib/admin/reports";

// Same look as src/app/(dashboard)/metrics/metrics-charts.tsx; those charts are typed to
// project data and label every point as a day, these take any series and bucket size.

export interface Series {
  key: string;
  label: string;
  color: string;
}

// "1.2M", "450K": at most 5 characters, so 6+ digit ticks fit the fixed axis width.
const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
const formatTick = (n: number) => compact.format(n);

function bucketLabel(unit: BucketUnit) {
  return (label: unknown) =>
    unit === "month" ? formatChartMonth(label) : unit === "week" ? `Week from ${formatChartDate(label)}` : formatChartDate(label);
}

function configOf(series: Series[]): ChartConfig {
  return Object.fromEntries(series.map((s) => [s.key, { label: s.label, color: s.color }]));
}

export function TimeSeriesChart({
  title,
  data,
  series,
  unit,
  kind = "bar",
}: {
  title: string;
  data: Record<string, number | string>[];
  series: Series[];
  unit: BucketUnit;
  kind?: "bar" | "area";
}) {
  const axes = (
    <>
      <CartesianGrid vertical={false} strokeDasharray="3 3" />
      <XAxis dataKey="date" tickFormatter={unit === "month" ? formatChartMonth : formatChartDate} tickLine={false} axisLine={false} tickMargin={8} minTickGap={16} />
      <YAxis tickLine={false} axisLine={false} tickMargin={8} allowDecimals={false} width={44} tickFormatter={formatTick} />
      <ChartTooltip content={<ChartTooltipContent labelFormatter={bucketLabel(unit)} />} />
    </>
  );
  return (
    <ChartContainer config={configOf(series)} className="h-[250px] w-full">
      {kind === "area" ? (
        <AreaChart data={data} accessibilityLayer title={title}>
          {axes}
          {series.map((s) => (
            <Area
              key={s.key}
              dataKey={s.key}
              type="monotone"
              fill={s.color}
              fillOpacity={0.15}
              stroke={s.color}
              strokeWidth={2}
            />
          ))}
        </AreaChart>
      ) : (
        <BarChart data={data} accessibilityLayer title={title}>
          {axes}
          {series.map((s) => (
            <Bar key={s.key} dataKey={s.key} fill={s.color} stackId="stack" />
          ))}
        </BarChart>
      )}
    </ChartContainer>
  );
}

export function CategoryChart({
  title,
  data,
  label,
  color = "var(--chart-2)",
}: {
  title: string;
  data: { name: string; count: number }[];
  label: string;
  color?: string;
}) {
  if (data.length === 0) {
    return <p className="flex h-[200px] items-center justify-center text-sm text-muted-foreground">No data yet.</p>;
  }
  return (
    <ChartContainer
      config={{ count: { label, color } }}
      className="w-full"
      // One row per category, so long lists stay readable.
      style={{ height: Math.max(160, data.length * 32 + 40) }}
    >
      <BarChart data={data} layout="vertical" accessibilityLayer title={title}>
        <CartesianGrid horizontal={false} strokeDasharray="3 3" />
        <XAxis type="number" tickLine={false} axisLine={false} tickMargin={8} allowDecimals={false} />
        <YAxis type="category" dataKey="name" tickLine={false} axisLine={false} tickMargin={8} width={110} />
        <ChartTooltip content={<ChartTooltipContent />} />
        <Bar dataKey="count" fill={color} radius={[0, 4, 4, 0]} />
      </BarChart>
    </ChartContainer>
  );
}
