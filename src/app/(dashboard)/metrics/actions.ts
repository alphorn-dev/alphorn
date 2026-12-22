"use server";

import { prisma } from "@/lib/db";
import { requireSession } from "@/lib/auth/server";

export interface DailyMessageCount {
  date: string; // YYYY-MM-DD
  count: number;
}

export interface DailyDeliveryStats {
  date: string; // YYYY-MM-DD
  delivered: number;
  failed: number;
}

export interface ChannelStats {
  channelId: string;
  channelName: string;
  channelType: string;
  delivered: number;
  failed: number;
  total: number;
}

export interface WebhookStats {
  webhookId: string;
  webhookName: string;
  messageCount: number;
}

export interface ErrorStats {
  error: string;
  count: number;
}

export interface DailyLatency {
  date: string; // YYYY-MM-DD
  avgMs: number;
}

export interface MetricsData {
  totalMessages: number;
  deliveredCount: number;
  failedCount: number; // includes stale ones, like the channel page
  deliveryRate: number | null; // percentage of the finished deliveries, null without any
  dailyMessages: DailyMessageCount[];
  dailyDeliveries: DailyDeliveryStats[];
  avgLatencyMs: number | null;
  avgRetries: number | null;
  pendingCount: number; // right now, whatever its age
  dailyLatency: DailyLatency[];
  topChannels: ChannelStats[];
  topWebhooks: WebhookStats[];
  topErrors: ErrorStats[];
}

export async function getMetrics(days: number = 30): Promise<MetricsData> {
  const session = await requireSession();
  const orgId = session.session.activeOrganizationId;
  if (!orgId) {
    return {
      totalMessages: 0,
      deliveredCount: 0,
      failedCount: 0,
      deliveryRate: null,
      dailyMessages: [],
      dailyDeliveries: [],
      avgLatencyMs: null,
      avgRetries: null,
      pendingCount: 0,
      dailyLatency: [],
      topChannels: [],
      topWebhooks: [],
      topErrors: [],
    };
  }

  // Bounded: the range drives several aggregate queries.
  const range = Math.min(Math.max(Math.trunc(Number(days)) || 30, 1), 365);
  const since = new Date();
  since.setUTCDate(since.getUTCDate() - range);
  // The charts show UTC days: start with a whole one, like the dashboard. "24h" stays exact.
  if (range > 1) since.setUTCHours(0, 0, 0, 0);

  // Few grouped queries, at most three at a time: they share the connection pool with incoming
  // webhooks. The totals and charts below are summed from the groups. A delivery is created in
  // the same statement as its message, so its createdAt stands for both.
  const [messageGroups, deliveryGroups] = await Promise.all([
    prisma.$queryRaw<{ date: Date; webhook_id: string; count: bigint }[]>`
      SELECT DATE("createdAt") as date, "webhookId" as webhook_id, COUNT(*)::bigint as count
      FROM "Message"
      WHERE "organizationId" = ${orgId}
        AND "createdAt" >= ${since}
      GROUP BY 1, 2
    `,
    prisma.$queryRaw<{ date: Date; channel_id: string; status: string; count: bigint; retries: bigint }[]>`
      SELECT
        DATE("Delivery"."createdAt") as date,
        "Delivery"."channelId" as channel_id,
        "Delivery"."status"::text as status,
        COUNT(*)::bigint as count,
        SUM(GREATEST("Delivery"."attempts" - 1, 0))::bigint as retries
      FROM "Delivery"
      JOIN "Channel" ON "Delivery"."channelId" = "Channel"."id"
      WHERE "Channel"."organizationId" = ${orgId}
        AND "Delivery"."createdAt" >= ${since}
      GROUP BY 1, 2, 3
    `,
  ]);
  const [pendingCount, latencyGroups, topErrorsRaw] = await Promise.all([
    // Whatever its age, so not from the groups above.
    prisma.delivery.count({
      where: { channel: { organizationId: orgId }, status: { in: ["PENDING", "PROCESSING"] } },
    }),
    prisma.$queryRaw<{ date: Date; count: bigint; sum_ms: number }[]>`
      SELECT
        DATE("Delivery"."deliveredAt") as date,
        COUNT(*)::bigint as count,
        SUM(EXTRACT(EPOCH FROM ("Delivery"."deliveredAt" - "Delivery"."createdAt")) * 1000)::float as sum_ms
      FROM "Delivery"
      JOIN "Channel" ON "Delivery"."channelId" = "Channel"."id"
      WHERE "Channel"."organizationId" = ${orgId}
        AND "Delivery"."status" = 'DELIVERED'
        AND "Delivery"."deliveredAt" IS NOT NULL
        AND "Delivery"."createdAt" >= ${since}
      GROUP BY 1
    `,
    prisma.$queryRaw<{ error: string; count: bigint }[]>`
      SELECT
        "Delivery"."lastError" as error,
        COUNT(*)::bigint as count
      FROM "Delivery"
      JOIN "Channel" ON "Delivery"."channelId" = "Channel"."id"
      WHERE "Channel"."organizationId" = ${orgId}
        AND "Delivery"."status" IN ('FAILED', 'STALE')
        AND "Delivery"."lastError" IS NOT NULL
        AND "Delivery"."createdAt" >= ${since}
      GROUP BY "Delivery"."lastError"
      ORDER BY count DESC
      LIMIT 10
    `,
  ]);

  const day = (date: Date) => new Date(date).toISOString().slice(0, 10);

  let totalMessages = 0;
  const msgMap = new Map<string, number>();
  const byWebhook = new Map<string, number>();
  for (const g of messageGroups) {
    const n = Number(g.count);
    totalMessages += n;
    msgMap.set(day(g.date), (msgMap.get(day(g.date)) ?? 0) + n);
    byWebhook.set(g.webhook_id, (byWebhook.get(g.webhook_id) ?? 0) + n);
  }

  let deliveredCount = 0;
  let failedCount = 0;
  let retries = 0;
  const delMap = new Map<string, { delivered: number; failed: number }>();
  const byChannel = new Map<string, { delivered: number; failed: number; total: number }>();
  for (const g of deliveryGroups) {
    const n = Number(g.count);
    const delivered = g.status === "DELIVERED" ? n : 0;
    const failed = g.status === "FAILED" || g.status === "STALE" ? n : 0;
    deliveredCount += delivered;
    failedCount += failed;
    if (delivered || failed) retries += Number(g.retries);

    const d = delMap.get(day(g.date)) ?? { delivered: 0, failed: 0 };
    delMap.set(day(g.date), { delivered: d.delivered + delivered, failed: d.failed + failed });
    const c = byChannel.get(g.channel_id) ?? { delivered: 0, failed: 0, total: 0 };
    byChannel.set(g.channel_id, {
      delivered: c.delivered + delivered,
      failed: c.failed + failed,
      total: c.total + n,
    });
  }

  // Finished deliveries only; waiting ones have no outcome yet.
  const finished = deliveredCount + failedCount;
  const deliveryRate = finished > 0 ? Math.round((deliveredCount / finished) * 1000) / 10 : null;
  const avgRetries = finished > 0 ? Math.round((retries / finished) * 10) / 10 : null;

  let latencyCount = 0;
  let latencySum = 0;
  const latencyMap = new Map<string, number>();
  for (const g of latencyGroups) {
    latencyCount += Number(g.count);
    latencySum += g.sum_ms;
    latencyMap.set(day(g.date), Math.round(g.sum_ms / Number(g.count)));
  }
  const avgLatencyMs = latencySum > 0 ? Math.round(latencySum / latencyCount) : null;

  // Fill in missing dates with zeros for continuous chart lines
  const dailyMessages: DailyMessageCount[] = [];
  const dailyDeliveries: DailyDeliveryStats[] = [];
  const dailyLatency: DailyLatency[] = [];
  for (let d = new Date(since); d <= new Date(); d.setUTCDate(d.getUTCDate() + 1)) {
    const key = day(d);
    dailyMessages.push({ date: key, count: msgMap.get(key) ?? 0 });
    const del = delMap.get(key);
    dailyDeliveries.push({
      date: key,
      delivered: del?.delivered ?? 0,
      failed: del?.failed ?? 0,
    });
    const avgMs = latencyMap.get(key);
    if (avgMs !== undefined) {
      dailyLatency.push({ date: key, avgMs });
    }
  }

  const topWebhookCounts = [...byWebhook].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 10);
  const topChannelCounts = [...byChannel].sort((a, b) => b[1].total - a[1].total || a[0].localeCompare(b[0])).slice(0, 10);
  const [webhooks, channels] = await Promise.all([
    prisma.webhook.findMany({
      where: { id: { in: topWebhookCounts.map(([id]) => id) }, organizationId: orgId },
      select: { id: true, name: true },
    }),
    prisma.channel.findMany({
      where: { id: { in: topChannelCounts.map(([id]) => id) }, organizationId: orgId },
      select: { id: true, name: true, type: true },
    }),
  ]);
  const topWebhooks: WebhookStats[] = topWebhookCounts.flatMap(([id, messageCount]) => {
    const w = webhooks.find((w) => w.id === id);
    return w ? [{ webhookId: id, webhookName: w.name, messageCount }] : [];
  });
  const topChannels: ChannelStats[] = topChannelCounts.flatMap(([id, counts]) => {
    const c = channels.find((c) => c.id === id);
    return c ? [{ channelId: id, channelName: c.name, channelType: c.type, ...counts }] : [];
  });

  const topErrors: ErrorStats[] = topErrorsRaw.map((r) => ({
    error: r.error,
    count: Number(r.count),
  }));

  return {
    totalMessages,
    deliveredCount,
    failedCount,
    deliveryRate,
    dailyMessages,
    dailyDeliveries,
    avgLatencyMs,
    avgRetries,
    pendingCount,
    dailyLatency,
    topChannels,
    topWebhooks,
    topErrors,
  };
}
