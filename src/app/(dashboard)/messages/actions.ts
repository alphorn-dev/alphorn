"use server";

import { z } from "zod";
import { prisma } from "@/lib/db";
import { DeliveryStatus } from "@/generated/prisma/client";
import { requireSession, requireOrgSession, requireAdminOrOwner } from "@/lib/auth/server";
import { getQueue, DELIVERY_QUEUE } from "@/lib/queue";
import { revalidatePath } from "next/cache";
import type { Prisma } from "@/generated/prisma/client";
import { evaluateFilter } from "@/lib/filter";
import type { FilterDefinition } from "@/lib/filter/schema";
import { persistMessageAndEnqueueDeliveries } from "@/lib/delivery";
import { isWithinRetryWindow } from "@/worker/retry-window";
import { messageOrderBy, parsePageSize } from "./query";
import {
  checkMessageQuotaForSubscription,
  getOrCreateSubscription,
} from "@/lib/billing/subscription";

export interface MessageFilters {
  q?: string;
  tag?: string;
  status?: string;
  priority?: string;
  webhook?: string;
  channel?: string;
  from?: string;
  to?: string;
  page?: string;
  /** "<column>.<asc|desc>", column one of MESSAGE_SORT_COLUMNS. */
  sort?: string;
  size?: string;
}

export async function getMessagesForOrg(filters: MessageFilters = {}) {
  const session = await requireSession();
  const orgId = session.session.activeOrganizationId;
  const pageSize = parsePageSize(filters.size);
  if (!orgId) return { messages: [], total: 0, page: 1, pageSize };

  // Capped so a crafted ?page= cannot force a huge OFFSET scan.
  const page = Math.min(10_000, Math.max(1, parseInt(filters.page ?? "1", 10) || 1));

  const where: Prisma.MessageWhereInput = {
    webhook: { organizationId: orgId },
  };

  if (filters.tag) {
    const tags = filters.tag.split(",");
    where.AND = tags.map((t) => ({ tags: { has: t } }));
  }

  if (filters.q) {
    where.OR = [
      { title: { contains: filters.q, mode: "insensitive" } },
      { message: { contains: filters.q, mode: "insensitive" } },
    ];
  }

  if (filters.priority) {
    const priorities = filters.priority.split(",").map(Number).filter(Boolean);
    if (priorities.length === 1) {
      where.priority = priorities[0];
    } else if (priorities.length > 1) {
      where.priority = { in: priorities };
    }
  }

  if (filters.from || filters.to) {
    where.createdAt = {
      ...(filters.from ? { gte: new Date(filters.from) } : {}),
      ...(filters.to ? { lte: new Date(filters.to + "T23:59:59.999Z") } : {}),
    };
  }

  if (filters.webhook) {
    const webhookIds = filters.webhook.split(",");
    if (webhookIds.length === 1) {
      where.webhookId = webhookIds[0];
    } else {
      where.webhookId = { in: webhookIds };
    }
  }

  // Status and channel narrow the same delivery: "failed on Slack" means a
  // Slack delivery that failed, not any failure plus any Slack delivery.
  if (filters.status || filters.channel) {
    where.deliveries = {
      some: {
        ...(filters.status ? { status: { in: filters.status.split(",") as DeliveryStatus[] } } : {}),
        ...(filters.channel ? { channelId: { in: filters.channel.split(",") } } : {}),
      },
    };
  }

  const [messages, total] = await Promise.all([
    prisma.message.findMany({
      where,
      // Only the columns the messages table renders - omit the payload JSONB
      // (up to the 1MB webhook body limit) and other unused Delivery fields.
      select: {
        id: true,
        title: true,
        message: true,
        priority: true,
        tags: true,
        createdAt: true,
        webhook: { select: { id: true, name: true, deletedAt: true } },
        deliveries: {
          select: {
            id: true,
            status: true,
            channel: { select: { id: true, name: true, type: true } },
          },
        },
      },
      orderBy: messageOrderBy(filters.sort),
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.message.count({ where }),
  ]);

  return { messages, total, page, pageSize };
}

// The tag filter only needs recently-seen tags, so bound the DISTINCT unnest to
// this window instead of scanning the org's entire Message history (no index
// helps this aggregate; the time bound is what keeps it cheap).
const TAG_WINDOW_DAYS = 30;

export async function getAllTagsForOrg(): Promise<string[]> {
  const session = await requireSession();
  const orgId = session.session.activeOrganizationId;
  if (!orgId) return [];

  const since = new Date(Date.now() - TAG_WINDOW_DAYS * 24 * 60 * 60 * 1000);
  const rows = await prisma.$queryRaw<{ tag: string }[]>`
    SELECT DISTINCT unnest("Message"."tags") AS tag
    FROM "Message"
    JOIN "Webhook" ON "Message"."webhookId" = "Webhook"."id"
    WHERE "Webhook"."organizationId" = ${orgId}
      AND "Message"."createdAt" >= ${since}
    ORDER BY tag ASC
  `;

  return rows.map((r) => r.tag);
}

export async function getMessageById(id: string) {
  const { orgId } = await requireOrgSession();

  return prisma.message.findFirst({
    where: {
      id,
      webhook: { organizationId: orgId },
    },
    include: {
      webhook: { select: { id: true, name: true, deletedAt: true } },
      deliveries: {
        include: { channel: { select: { id: true, name: true, type: true } } },
        orderBy: { createdAt: "desc" },
      },
    },
  });
}

export async function resendDelivery(deliveryId: string) {
  const { orgId } = await requireAdminOrOwner();

  const delivery = await prisma.delivery.findFirst({
    where: {
      id: deliveryId,
      channel: { organizationId: orgId },
    },
  });

  if (!delivery) throw new Error("Delivery not found");
  if (delivery.status === "PENDING" || delivery.status === "PROCESSING") {
    throw new Error("Delivery is already in progress");
  }
  // The worker never sends rows past the retry window, so a resend would sit
  // PENDING forever.
  if (!isWithinRetryWindow(delivery.createdAt)) {
    throw new Error("Deliveries older than 24 hours can't be resent");
  }

  await prisma.delivery.update({
    where: { id: deliveryId },
    data: { status: "PENDING", lastError: null },
  });

  const queue = await getQueue();
  await queue.send(DELIVERY_QUEUE, { deliveryId });
}

/** Re-queues every FAILED/STALE delivery of a message still inside the retry window. */
export async function resendFailedDeliveries(messageId: string): Promise<number> {
  const { orgId } = await requireAdminOrOwner();

  const failed = await prisma.delivery.findMany({
    where: {
      messageId,
      channel: { organizationId: orgId },
      status: { in: ["FAILED", "STALE"] },
    },
    select: { id: true, createdAt: true },
  });
  // Same window as resendDelivery: the worker skips older rows.
  const ids = failed.filter((d) => isWithinRetryWindow(d.createdAt)).map((d) => d.id);
  if (ids.length === 0) throw new Error("No failed deliveries can be resent");

  await prisma.delivery.updateMany({
    where: { id: { in: ids }, status: { in: ["FAILED", "STALE"] } },
    data: { status: "PENDING", lastError: null },
  });

  const queue = await getQueue();
  await Promise.all(ids.map((deliveryId) => queue.send(DELIVERY_QUEUE, { deliveryId })));
  return ids.length;
}

export async function getMessageDeliveries(messageId: string) {
  const session = await requireSession();
  const orgId = session.session.activeOrganizationId;
  if (!orgId) return null;

  return prisma.delivery.findMany({
    where: {
      messageId,
      channel: { organizationId: orgId },
    },
    include: { channel: { select: { id: true, name: true, type: true } } },
    orderBy: { createdAt: "desc" },
  });
}

// Same columns as the dashboard's recent-messages card.
const recentMessageSelect = {
  id: true,
  title: true,
  createdAt: true,
  webhook: { select: { id: true, name: true, deletedAt: true } },
  deliveries: {
    select: {
      id: true,
      status: true,
      channel: { select: { id: true, name: true, type: true } },
    },
  },
} satisfies Prisma.MessageSelect;

export async function getRecentMessagesForWebhook(webhookId: string) {
  const { orgId } = await requireOrgSession();
  return prisma.message.findMany({
    where: { webhookId, webhook: { organizationId: orgId } },
    select: recentMessageSelect,
    orderBy: { createdAt: "desc" },
    take: 5,
  });
}

export async function getWebhooksForSend() {
  const session = await requireSession();
  const orgId = session.session.activeOrganizationId;
  if (!orgId) return [];

  return prisma.webhook.findMany({
    where: { organizationId: orgId, enabled: true, deletedAt: null },
    select: { id: true, name: true },
    orderBy: { name: "asc" },
  });
}

const testMessageSchema = z.object({
  title: z.string().max(200),
  messageText: z.string().min(1, "Message is required").max(4000),
  priority: z.number().int().min(1).max(5).nullish(),
  tags: z.array(z.string().max(50)).max(20).optional(),
});

export async function sendTestMessage(
  webhookId: string,
  title: string,
  messageText: string,
  priority?: number | null,
  tags?: string[],
): Promise<{ ok: true; messageId: string } | { ok: false; error: string }> {
  const { orgId } = await requireAdminOrOwner();
  // Same caps as messages received on a webhook (src/lib/webhook-extract).
  ({ title, messageText, priority, tags } = testMessageSchema.parse({ title, messageText, priority, tags }));

  const webhook = await prisma.webhook.findFirst({
    where: { id: webhookId, organizationId: orgId, enabled: true, deletedAt: null },
    include: { channels: { include: { channel: true } } },
  });
  if (!webhook) return { ok: false, error: "Webhook not found" };

  // A UI test message is a real message: it is stored and delivered, so it
  // counts against the quota like one received on the webhook.
  const quota = await checkMessageQuotaForSubscription(orgId, await getOrCreateSubscription(orgId));
  // Expected outcomes are returned, not thrown: React masks thrown action
  // messages in production and Next reports them as request errors.
  if (!quota.allowed) {
    return {
      ok: false,
      error: `Your organization has used all ${quota.limit.toLocaleString("en-US")} messages for this billing period. Upgrade your plan or buy a message pack in Billing to send more.`,
    };
  }

  const normalizedTags = tags?.filter(Boolean) ?? [];
  const payload = { title, message: messageText, _source: "ui" };
  const filterMessage = {
    title,
    message: messageText,
    priority: priority ?? null,
    tags: normalizedTags,
    payload,
  };
  // Same eligibility as the receiver (src/app/n/[publicId]/route.ts),
  // including the per-webhook mute on the link.
  const enabledChannels = webhook.channels.filter(
    (wc) =>
      wc.enabled &&
      wc.channel.enabled &&
      evaluateFilter(filterMessage, wc.filter as FilterDefinition | null),
  );
  if (enabledChannels.length === 0) {
    return { ok: false, error: "No enabled channels matched for this webhook" };
  }

  const { messageId } = await persistMessageAndEnqueueDeliveries({
    webhookId: webhook.id,
    title,
    message: messageText,
    priority: priority ?? null,
    tags: normalizedTags,
    payload,
    channelIds: enabledChannels.map((wc) => wc.channelId),
  });

  revalidatePath("/messages");
  return { ok: true, messageId };
}

export async function getDashboardStats() {
  const session = await requireSession();
  const orgId = session.session.activeOrganizationId;
  if (!orgId) {
    return {
      totalMessages: 0,
      totalDeliveries: 0,
      deliveredCount: 0,
      failedCount: 0,
      staleCount: 0,
      pendingCount: 0,
      recentMessages: [],
      setup: { hasWebhook: false, hasChannel: false, hasLinkedChannel: false },
    };
  }

  const [totalMessages, deliveryCountsRaw, recentMessages, webhook, channel, link] = await Promise.all([
    prisma.message.count({
      where: { webhook: { organizationId: orgId } },
    }),
    prisma.$queryRaw<
      {
        delivered: bigint;
        failed: bigint;
        stale: bigint;
        pending: bigint;
      }[]
    >`
      SELECT
        COUNT(*) FILTER (WHERE "Delivery"."status" = 'DELIVERED')::bigint AS delivered,
        COUNT(*) FILTER (WHERE "Delivery"."status" = 'FAILED')::bigint AS failed,
        COUNT(*) FILTER (WHERE "Delivery"."status" = 'STALE')::bigint AS stale,
        COUNT(*) FILTER (WHERE "Delivery"."status" IN ('PENDING', 'PROCESSING'))::bigint AS pending
      FROM "Delivery"
      JOIN "Channel" ON "Delivery"."channelId" = "Channel"."id"
      WHERE "Channel"."organizationId" = ${orgId}
    `,
    prisma.message.findMany({
      where: { webhook: { organizationId: orgId } },
      // Recent-messages card only shows title/webhook/status/time - omit the
      // payload JSONB and unused Delivery fields.
      select: recentMessageSelect,
      orderBy: { createdAt: "desc" },
      take: 10,
    }),
    // Onboarding checklist: existence checks only.
    prisma.webhook.findFirst({ where: { organizationId: orgId, deletedAt: null }, select: { id: true } }),
    prisma.channel.findFirst({ where: { organizationId: orgId, deletedAt: null }, select: { id: true } }),
    prisma.webhookChannel.findFirst({
      where: { webhook: { organizationId: orgId, deletedAt: null }, channel: { deletedAt: null } },
      select: { webhookId: true },
    }),
  ]);

  const counts = deliveryCountsRaw[0];
  const deliveredCount = counts ? Number(counts.delivered) : 0;
  const failedCount = counts ? Number(counts.failed) : 0;
  const staleCount = counts ? Number(counts.stale) : 0;
  const pendingCount = counts ? Number(counts.pending) : 0;

  return {
    totalMessages,
    totalDeliveries: deliveredCount + failedCount + staleCount + pendingCount,
    deliveredCount,
    failedCount,
    staleCount,
    pendingCount,
    recentMessages,
    setup: { hasWebhook: !!webhook, hasChannel: !!channel, hasLinkedChannel: !!link },
  };
}
