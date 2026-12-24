// Cross-tenant delivery failure overview for the admin panel (see queries.ts for the rules:
// import only from src/app/admin/; counts, names, types and times only, never lastError,
// message content or channel config).
//
// Delivery is the largest table on the hosted instance. Every query below is bounded by
// status + createdAt, so it range-scans one of its indexes:
// - status counts and the stuck count: Delivery(status, createdAt)
// - failed rows per channel: Delivery(status, createdAt), status = FAILED
// - totals of the failing channels: Delivery(channelId, status, createdAt), one probe per channel
import { z } from "zod";
import { prisma } from "@/lib/db";
import { DeliveryStatus } from "@/generated/prisma/client";

export const deliveryRangeSchema = z.enum(["24h", "7d"]).catch("24h");
export type DeliveryRange = z.infer<typeof deliveryRangeSchema>;

const HOUR_MS = 3_600_000;
const RANGE_MS: Record<DeliveryRange, number> = { "24h": 24 * HOUR_MS, "7d": 7 * 24 * HOUR_MS };
const STUCK_AFTER_MS = 15 * 60_000;
const CHANNEL_LIMIT = 100;
const ALL_STATUSES = Object.values(DeliveryStatus);

interface FailingChannel {
  channelId: string;
  name: string;
  type: string;
  deleted: boolean;
  projectId: string;
  projectName: string;
  failed: number;
  total: number;
  lastFailure: Date;
}

export async function getDeliveryFailures(range: DeliveryRange, now = new Date()) {
  const since = new Date(now.getTime() - RANGE_MS[range]);

  const [byStatus, stuck, channels] = await Promise.all([
    prisma.delivery.groupBy({
      by: ["status"],
      where: { status: { in: ALL_STATUSES }, createdAt: { gte: since } },
      _count: { _all: true },
    }),
    prisma.delivery.count({
      where: {
        status: { in: ["PENDING", "PROCESSING"] },
        createdAt: { gte: since, lt: new Date(now.getTime() - STUCK_AFTER_MS) },
      },
    }),
    // Totals only for channels that failed: the status list keeps the per-channel probe on
    // (channelId, status, createdAt) instead of every delivery the channel ever had.
    prisma.$queryRaw<FailingChannel[]>`
      WITH failed AS (
        SELECT "channelId", COUNT(*)::int AS failed, MAX("createdAt") AS last_failure
        FROM "Delivery"
        WHERE "status" = 'FAILED' AND "createdAt" >= ${since}
        GROUP BY "channelId"
      )
      SELECT f."channelId", c."name", c."type", c."deletedAt" IS NOT NULL AS deleted,
        o."id" AS "projectId", o."name" AS "projectName", f.failed, f.last_failure AS "lastFailure",
        (SELECT COUNT(*)::int FROM "Delivery" t
          WHERE t."channelId" = f."channelId"
            AND t."status" = ANY(${ALL_STATUSES}::"DeliveryStatus"[])
            AND t."createdAt" >= ${since}) AS total
      FROM failed f
      JOIN "Channel" c ON c."id" = f."channelId"
      JOIN "Organization" o ON o."id" = c."organizationId"
      ORDER BY f.failed DESC, c."id"
    `,
  ]);

  const counts = Object.fromEntries(ALL_STATUSES.map((s) => [s, 0])) as Record<DeliveryStatus, number>;
  for (const row of byStatus) counts[row.status] = row._count._all;
  const total = ALL_STATUSES.reduce((n, s) => n + counts[s], 0);

  const types = new Map<string, { type: string; failed: number; total: number; projects: Set<string> }>();
  for (const c of channels) {
    const t = types.get(c.type) ?? { type: c.type, failed: 0, total: 0, projects: new Set<string>() };
    t.failed += c.failed;
    t.total += c.total;
    t.projects.add(c.projectId);
    types.set(c.type, t);
  }

  return {
    since,
    summary: {
      total,
      delivered: counts.DELIVERED,
      failed: counts.FAILED,
      stale: counts.STALE,
      stuck,
    },
    // ponytail: every failing channel is loaded to build the per-type sums, only the top 100 are listed.
    byChannel: channels.slice(0, CHANNEL_LIMIT),
    byType: [...types.values()]
      .map(({ projects, ...t }) => ({ ...t, projects: projects.size }))
      .sort((a, b) => b.failed - a.failed || a.type.localeCompare(b.type)),
  };
}
