// Cross-tenant aggregates for the admin Reports page (see queries.ts for the rules: import
// only from src/app/admin/, select counts and names only, never content or config).
//
// Index notes (the hosted Message and Delivery tables are large):
// - Messages are summed from UsageCounter, never counted from Message.
// - Deliveries filter on createdAt, served by Delivery(status, createdAt) (PG 18 skip scan
//   over the five statuses, index-only where the visibility map allows).
// - User, Organization, Webhook, Channel and SubscriptionEvent have no createdAt/occurredAt
//   index; they are small (one row per account or configuration change).
import { z } from "zod";
import { prisma } from "@/lib/db";
import { isBillingEnabled } from "@/lib/billing/paddle";
import { getProjectsPerPlan } from "./queries";

export const reportRangeSchema = z.enum(["30d", "90d", "12m"]).catch("90d");
export type ReportRange = z.infer<typeof reportRangeSchema>;

// Fixed allow-list: the only values that reach date_trunc.
const UNIT = { "30d": "day", "90d": "week", "12m": "month" } as const;
export type BucketUnit = (typeof UNIT)[ReportRange];

/** UTC bucket starts as "yyyy-MM-dd", oldest first; weeks start on Monday like Postgres' date_trunc. */
export function bucketKeys(range: ReportRange, now = new Date()): string[] {
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  const d = now.getUTCDate();
  const unit = UNIT[range];
  const starts =
    unit === "month"
      ? Array.from({ length: 12 }, (_, i) => Date.UTC(y, m - 11 + i, 1))
      : unit === "week"
        ? Array.from({ length: 13 }, (_, i) => Date.UTC(y, m, d - ((now.getUTCDay() + 6) % 7) - 7 * (12 - i)))
        : Array.from({ length: 30 }, (_, i) => Date.UTC(y, m, d - 29 + i));
  return starts.map((t) => new Date(t).toISOString().slice(0, 10));
}

type Point = { date: string } & Record<string, number | string>;

/** One point per bucket, every field 0 unless a row says otherwise. */
function fill(keys: string[], fields: string[], rows: { bucket: string; field: string; n: number }[]): Point[] {
  const points = new Map<string, Point>(
    keys.map((k) => [k, { date: k, ...Object.fromEntries(fields.map((f) => [f, 0])) }]),
  );
  for (const r of rows) {
    const p = points.get(r.bucket);
    if (p) p[r.field] = r.n;
  }
  return [...points.values()];
}

const WEBHOOK_BINS = ["0", "1", "2-5", "6-20", "21+"];

export async function getAdminReports(range: ReportRange, now = new Date()) {
  const unit: BucketUnit = UNIT[range];
  const keys = bucketKeys(range, now);
  const since = new Date(`${keys[0]}T00:00:00Z`);
  const billing = isBillingEnabled();

  const [
    users,
    usersWithTwoFactor,
    projects,
    webhooks,
    channels,
    usersBefore,
    growthRows,
    messageRows,
    deliveryRows,
    channelTypes,
    webhookModes,
    webhookBins,
    topProjects,
    billingData,
  ] = await Promise.all([
    prisma.user.count(),
    // Either factor counts, like hasSecondFactor() in src/lib/auth/second-factor.ts.
    prisma.user.count({ where: { OR: [{ twoFactorEnabled: true }, { passkeys: { some: {} } }] } }),
    prisma.organization.count(),
    prisma.webhook.count({ where: { deletedAt: null } }),
    prisma.channel.count({ where: { deletedAt: null } }),
    prisma.user.count({ where: { createdAt: { lt: since } } }),
    // Rows created per bucket, including webhooks and channels deleted since.
    prisma.$queryRaw<{ field: string; bucket: string; n: number }[]>`
      SELECT 'users' AS field, to_char(date_trunc(${unit}::text, "createdAt"), 'YYYY-MM-DD') AS bucket, COUNT(*)::int AS n
        FROM "User" WHERE "createdAt" >= ${since} GROUP BY 2
      UNION ALL
      SELECT 'projects', to_char(date_trunc(${unit}::text, "createdAt"), 'YYYY-MM-DD'), COUNT(*)::int
        FROM "Organization" WHERE "createdAt" >= ${since} GROUP BY 2
      UNION ALL
      SELECT 'webhooks', to_char(date_trunc(${unit}::text, "createdAt"), 'YYYY-MM-DD'), COUNT(*)::int
        FROM "Webhook" WHERE "createdAt" >= ${since} GROUP BY 2
      UNION ALL
      SELECT 'channels', to_char(date_trunc(${unit}::text, "createdAt"), 'YYYY-MM-DD'), COUNT(*)::int
        FROM "Channel" WHERE "createdAt" >= ${since} GROUP BY 2
    `,
    prisma.$queryRaw<{ bucket: string; n: number }[]>`
      SELECT to_char(date_trunc(${unit}::text, "hour"), 'YYYY-MM-DD') AS bucket, SUM("count")::int AS n
      FROM "UsageCounter" WHERE "hour" >= ${since} GROUP BY 1
    `,
    prisma.$queryRaw<{ bucket: string; delivered: number; failed: number; total: number }[]>`
      SELECT to_char(date_trunc(${unit}::text, "createdAt"), 'YYYY-MM-DD') AS bucket,
        COUNT(*) FILTER (WHERE "status" = 'DELIVERED')::int AS delivered,
        COUNT(*) FILTER (WHERE "status" = 'FAILED')::int AS failed,
        COUNT(*)::int AS total
      FROM "Delivery" WHERE "createdAt" >= ${since} GROUP BY 1
    `,
    prisma.channel.groupBy({ by: ["type"], where: { deletedAt: null }, _count: { _all: true } }),
    prisma.webhook.groupBy({
      by: ["extractMode", "extractSource"],
      where: { deletedAt: null },
      _count: { _all: true },
    }),
    prisma.$queryRaw<{ bin: string; n: number }[]>`
      SELECT CASE WHEN n = 0 THEN '0' WHEN n = 1 THEN '1' WHEN n <= 5 THEN '2-5' WHEN n <= 20 THEN '6-20' ELSE '21+' END AS bin,
        COUNT(*)::int AS n
      FROM (
        SELECT o."id", COUNT(w."id") AS n FROM "Organization" o
        LEFT JOIN "Webhook" w ON w."organizationId" = o."id" AND w."deletedAt" IS NULL
        GROUP BY o."id"
      ) per_project
      GROUP BY 1
    `,
    topProjectsByMessages(since),
    billing ? billingReport(unit, keys, since) : null,
  ]);

  const growth = fill(keys, ["users", "projects", "webhooks", "channels"], growthRows);
  let runningUsers = usersBefore;
  const totalUsers = growth.map((p) => ({ date: p.date, users: (runningUsers += p.users as number) }));

  const messages = fill(keys, ["count"], messageRows.map((r) => ({ bucket: r.bucket, field: "count", n: r.n })));
  const deliveries = fill(
    keys,
    ["delivered", "failed", "other"],
    deliveryRows.flatMap((r) => [
      { bucket: r.bucket, field: "delivered", n: r.delivered },
      { bucket: r.bucket, field: "failed", n: r.failed },
      { bucket: r.bucket, field: "other", n: r.total - r.delivered - r.failed },
    ]),
  );
  const binCounts = new Map(webhookBins.map((b) => [b.bin, b.n]));

  return {
    range,
    unit,
    totals: {
      users,
      newUsers: growth.reduce((sum, p) => sum + (p.users as number), 0),
      usersWithTwoFactor,
      projects,
      webhooks,
      channels,
      messages: messageRows.reduce((s, r) => s + r.n, 0),
      deliveries: deliveryRows.reduce((s, r) => s + r.total, 0),
    },
    growth,
    totalUsers,
    messages,
    deliveries,
    channelsByType: channelTypes
      .map((c) => ({ name: c.type, count: c._count._all }))
      .sort((a, b) => b.count - a.count),
    webhooksByExtraction: webhookModes
      .map((w) => ({
        name: w.extractMode === "auto" ? `auto: ${w.extractSource ?? "detect"}` : w.extractMode,
        count: w._count._all,
      }))
      .sort((a, b) => b.count - a.count),
    projectsByWebhookCount: WEBHOOK_BINS.map((bin) => ({ name: bin, count: binCounts.get(bin) ?? 0 })),
    topProjects,
    billing: billingData && {
      projectsPerPlan: billingData.projectsPerPlan,
      events: billingData.events,
    },
  };
}

async function topProjectsByMessages(since: Date) {
  const top = await prisma.usageCounter.groupBy({
    by: ["organizationId"],
    where: { hour: { gte: since } },
    _sum: { count: true },
    orderBy: [{ _sum: { count: "desc" } }, { organizationId: "asc" }],
    take: 10,
  });
  const orgs = await prisma.organization.findMany({
    where: { id: { in: top.map((t) => t.organizationId) } },
    select: {
      id: true,
      name: true,
      _count: {
        select: { webhooks: { where: { deletedAt: null } }, channels: { where: { deletedAt: null } } },
      },
    },
  });
  const byId = new Map(orgs.map((o) => [o.id, o]));
  return top.flatMap((t) => {
    const org = byId.get(t.organizationId);
    return org
      ? [
          {
            id: org.id,
            name: org.name,
            messages: t._sum.count ?? 0,
            webhooks: org._count.webhooks,
            channels: org._count.channels,
          },
        ]
      : [];
  });
}

async function billingReport(unit: BucketUnit, keys: string[], since: Date) {
  const [projectsPerPlan, eventRows] = await Promise.all([
    getProjectsPerPlan(),
    prisma.$queryRaw<{ field: string; bucket: string; n: number }[]>`
      SELECT "type" AS field, to_char(date_trunc(${unit}::text, "occurredAt"), 'YYYY-MM-DD') AS bucket, COUNT(*)::int AS n
      FROM "SubscriptionEvent" WHERE "occurredAt" >= ${since} GROUP BY 1, 2
    `,
  ]);
  const types = [...new Set(eventRows.map((r) => r.field))].sort();
  return { projectsPerPlan, events: { types, data: fill(keys, types, eventRows) } };
}
