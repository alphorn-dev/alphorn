"use server";

import { randomUUID } from "crypto";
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
import { messageOrderBy, parseList, parsePageSize } from "./query";
import { idSchema } from "@/lib/schemas";
import { enforceRateLimit, RateLimitError } from "@/lib/rate-limit";
import { runAction, UserError, type ActionResult } from "@/lib/action-result";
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

// Postgres text can't hold a NUL character, not even as a search value.
const text = (max: number) => z.string().max(max).refine((v) => !v.includes("\0"));

// Comma-separated URL list, bounded in count and item length.
const listSchema = <T>(item: z.ZodType<T, string>, maxItems: number) =>
  z.string().transform(parseList).pipe(z.array(item).max(maxItems)).optional().catch(undefined);

// Zod accepts the year 0000, Postgres doesn't.
const daySchema = z.iso.date().refine((day) => day >= "1970").optional().catch(undefined);

// Bounds for URL-controlled filters; normal use stays far below them. An invalid one is ignored.
const messageFiltersSchema = z.object({
  q: text(200).optional().catch(undefined),
  // ponytail: received tags have no length cap, so this one is generous.
  tag: listSchema(text(200), 20),
  status: listSchema(z.string().pipe(z.enum(DeliveryStatus)), 10),
  priority: listSchema(z.string().transform(Number).pipe(z.int().min(1).max(5)), 5),
  webhook: listSchema(text(128), 100),
  channel: listSchema(text(128), 100),
  from: daySchema,
  to: daySchema,
  page: z.string().max(10).optional().catch(undefined),
  sort: z.string().max(40).optional().catch(undefined),
  size: z.string().max(10).optional().catch(undefined),
});

const deliveryChannelSelect = { id: true, name: true, type: true, deletedAt: true } satisfies Prisma.ChannelSelect;

// Counting every match of a large project would read all of them on each page view.
const COUNT_CAP = 10_000;

export async function getMessagesForOrg(rawFilters: MessageFilters = {}) {
  const session = await requireSession();
  const filters = messageFiltersSchema.parse(rawFilters);
  // What was applied, for the page to show: the raw values without the ignored ones.
  const applied: MessageFilters = Object.fromEntries(
    Object.entries(rawFilters).filter(([key]) => filters[key as keyof typeof filters] !== undefined),
  );
  const orgId = session.session.activeOrganizationId;
  const pageSize = parsePageSize(filters.size);
  if (!orgId) return { messages: [], total: 0, totalCapped: false, page: 1, pageSize, filters: applied };

  // Capped so a crafted ?page= cannot force a huge OFFSET scan.
  let page = Math.min(COUNT_CAP / pageSize, Math.max(1, parseInt(filters.page ?? "1", 10) || 1));

  const where: Prisma.MessageWhereInput = { organizationId: orgId };

  if (filters.tag?.length) {
    where.AND = filters.tag.map((t) => ({ tags: { has: t } }));
  }

  if (filters.q) {
    where.OR = [
      { title: { contains: filters.q, mode: "insensitive" } },
      { message: { contains: filters.q, mode: "insensitive" } },
    ];
  }

  if (filters.priority?.length) {
    where.priority = { in: filters.priority };
  }

  if (filters.from || filters.to) {
    where.createdAt = {
      ...(filters.from ? { gte: new Date(filters.from) } : {}),
      ...(filters.to ? { lte: new Date(filters.to + "T23:59:59.999Z") } : {}),
    };
  }

  if (filters.webhook?.length) {
    where.webhookId = { in: filters.webhook };
  }

  // Status and channel narrow the same delivery: "failed on Slack" means a
  // Slack delivery that failed, not any failure plus any Slack delivery.
  if (filters.status?.length || filters.channel?.length) {
    where.deliveries = {
      some: {
        ...(filters.status?.length ? { status: { in: filters.status } } : {}),
        ...(filters.channel?.length ? { channelId: { in: filters.channel } } : {}),
      },
    };
  }

  const findPage = (page: number) =>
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
            channel: { select: deliveryChannelSelect },
          },
        },
      },
      orderBy: messageOrderBy(filters.sort),
      skip: (page - 1) * pageSize,
      take: pageSize,
    });
  const [requested, count] = await Promise.all([
    findPage(page),
    prisma.message.count({ where, take: COUNT_CAP + 1 }),
  ]);
  let messages = requested;
  const total = Math.min(count, COUNT_CAP);
  // Past the end (an old link, or messages deleted since): show the last page.
  const lastPage = Math.max(1, Math.ceil(total / pageSize));
  if (page > lastPage) {
    page = lastPage;
    messages = await findPage(page);
  }

  return { messages, total, totalCapped: count > COUNT_CAP, page, pageSize, filters: applied };
}

// The tag filter only needs recently-seen tags, so bound the unnest to this
// window instead of scanning the org's entire Message history. Tags can hold
// unique values (ids, hosts): only the most used ones are worth a checkbox.
const TAG_WINDOW_DAYS = 30;
const TAG_LIMIT = 200;

export async function getAllTagsForOrg(): Promise<string[]> {
  const session = await requireSession();
  const orgId = session.session.activeOrganizationId;
  if (!orgId) return [];

  const since = new Date(Date.now() - TAG_WINDOW_DAYS * 24 * 60 * 60 * 1000);
  const rows = await prisma.$queryRaw<{ tag: string }[]>`
    SELECT tag FROM "Message", unnest("tags") AS tag
    WHERE "organizationId" = ${orgId} AND "createdAt" >= ${since}
    GROUP BY tag
    ORDER BY COUNT(*) DESC, tag ASC
    LIMIT ${TAG_LIMIT}
  `;

  return rows.map((r) => r.tag).sort((a, b) => a.localeCompare(b));
}

export async function getMessageById(id: string) {
  const { orgId } = await requireOrgSession();
  // Straight from the URL; Postgres rejects a query for anything but a UUID.
  if (!z.guid().safeParse(id).success) return null;

  return prisma.message.findFirst({
    where: {
      id,
      webhook: { organizationId: orgId },
    },
    include: {
      webhook: { select: { id: true, name: true, deletedAt: true } },
      deliveries: {
        include: { channel: { select: deliveryChannelSelect } },
        orderBy: { createdAt: "desc" },
      },
    },
  });
}

// Far above what clicking through failures needs; keeps a script from hammering the providers.
async function limitResends(orgId: string) {
  try {
    await enforceRateLimit(`app:resend:${orgId}`, 60, 60_000);
  } catch (err) {
    if (err instanceof RateLimitError) throw new UserError("Too many resends, try again in a minute");
    throw err;
  }
}

/**
 * Sets deliveries back to PENDING and queues them, but only those whose status is still one of
 * `from`: the worker or another resend may have picked them up since they were read.
 */
async function requeue(orgId: string, ids: string[], from: DeliveryStatus[]): Promise<number> {
  const rows = await prisma.delivery.updateManyAndReturn({
    where: { id: { in: ids }, channel: { organizationId: orgId, deletedAt: null }, status: { in: from } },
    data: { status: "PENDING", lastError: null },
    select: { id: true, channelId: true },
  });
  if (rows.length === 0) throw new UserError("Delivery is already in progress");

  const queue = await getQueue();
  await Promise.all(
    rows.map((d) =>
      queue.send(DELIVERY_QUEUE, { deliveryId: d.id, idempotencyKey: randomUUID() }, { group: { id: d.channelId } }),
    ),
  );
  return rows.length;
}

export async function resendDelivery(deliveryId: string): Promise<ActionResult> {
  return runAction(async () => {
    const { orgId } = await requireAdminOrOwner();
    deliveryId = idSchema.parse(deliveryId);
    await limitResends(orgId);

    const delivery = await prisma.delivery.findFirst({
      where: {
        id: deliveryId,
        channel: { organizationId: orgId },
      },
      include: { channel: { select: { deletedAt: true } } },
    });

    if (!delivery) throw new UserError("Delivery not found");
    if (delivery.channel.deletedAt) throw new UserError("This channel was deleted");
    if (delivery.status === "PENDING" || delivery.status === "PROCESSING") {
      throw new UserError("Delivery is already in progress");
    }
    // The worker never sends rows past the retry window, so a resend would sit
    // PENDING forever.
    if (!isWithinRetryWindow(delivery.createdAt)) {
      throw new UserError("Deliveries older than 24 hours can't be resent");
    }

    await requeue(orgId, [delivery.id], [delivery.status]);
  });
}

/** Re-queues every FAILED/STALE delivery of a message still inside the retry window. */
export async function resendFailedDeliveries(messageId: string): Promise<ActionResult<number>> {
  return runAction(async () => {
    const { orgId } = await requireAdminOrOwner();
    messageId = idSchema.parse(messageId);
    await limitResends(orgId);

    const failed = await prisma.delivery.findMany({
      where: {
        messageId,
        channel: { organizationId: orgId, deletedAt: null },
        status: { in: ["FAILED", "STALE"] },
      },
      select: { id: true, createdAt: true },
    });
    // Same window as resendDelivery: the worker skips older rows.
    const resend = failed.filter((d) => isWithinRetryWindow(d.createdAt));
    if (resend.length === 0) throw new UserError("No failed deliveries can be resent");

    return requeue(orgId, resend.map((d) => d.id), ["FAILED", "STALE"]);
  });
}

export async function getMessageDeliveries(messageId: string) {
  const session = await requireSession();
  const orgId = session.session.activeOrganizationId;
  if (!orgId) return null;
  messageId = idSchema.parse(messageId);

  return prisma.delivery.findMany({
    where: {
      messageId,
      channel: { organizationId: orgId },
    },
    include: { channel: { select: deliveryChannelSelect } },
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
      channel: { select: deliveryChannelSelect },
    },
  },
} satisfies Prisma.MessageSelect;

export async function getRecentMessagesForWebhook(webhookId: string) {
  const { orgId } = await requireOrgSession();
  webhookId = idSchema.parse(webhookId);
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

/** For the message filter: disabled webhooks have messages too. */
export async function getWebhooksForFilter() {
  const session = await requireSession();
  const orgId = session.session.activeOrganizationId;
  if (!orgId) return [];

  return prisma.webhook.findMany({
    where: { organizationId: orgId, deletedAt: null },
    select: { id: true, name: true },
    orderBy: { name: "asc" },
  });
}

const testMessageSchema = z.object({
  title: z.string().max(200, "Title must be 200 characters or fewer"),
  messageText: z.string().min(1, "Message is required").max(4000, "Message must be 4000 characters or fewer"),
  priority: z.number().int().min(1).max(5).nullish(),
  tags: z.array(z.string().max(50, "Tags must be 50 characters or fewer")).max(20, "Use at most 20 tags").optional(),
});

export async function sendTestMessage(
  webhookId: string,
  title: string,
  messageText: string,
  priority?: number | null,
  tags?: string[],
): Promise<ActionResult<{ messageId: string }>> {
  return runAction(async () => {
    const { orgId } = await requireAdminOrOwner();
    webhookId = idSchema.parse(webhookId);
    // Same caps as messages received on a webhook (src/lib/webhook-extract).
    ({ title, messageText, priority, tags } = testMessageSchema.parse({ title, messageText, priority, tags }));

    const webhook = await prisma.webhook.findFirst({
      where: { id: webhookId, organizationId: orgId, enabled: true, deletedAt: null },
      include: { channels: { include: { channel: true } } },
    });
    if (!webhook) throw new UserError("Webhook not found");

    // A UI test message is a real message: it is stored and delivered, so it
    // counts against the quota like one received on the webhook.
    const quota = await checkMessageQuotaForSubscription(orgId, await getOrCreateSubscription(orgId));
    if (!quota.allowed) {
      throw new UserError(
        `Your organization has used all ${quota.limit.toLocaleString("en-US")} messages for this billing period. Upgrade your plan or buy a message pack in Billing to send more.`,
      );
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
      throw new UserError("No enabled channels matched for this webhook");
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
    return { messageId };
  });
}

const STATS_WINDOW_DAYS = 30;

export async function getDashboardStats() {
  // Whole UTC days, as the message list's `from` filter counts them.
  const since = new Date(Date.now() - STATS_WINDOW_DAYS * 24 * 60 * 60 * 1000);
  since.setUTCHours(0, 0, 0, 0);
  const from = since.toISOString().slice(0, 10);

  const session = await requireSession();
  const orgId = session.session.activeOrganizationId;
  if (!orgId) {
    return {
      from,
      totalMessages: 0,
      totalDeliveries: 0,
      deliveredCount: 0,
      failedCount: 0,
      staleCount: 0,
      pendingCount: 0,
      recentMessages: [],
      setup: { hasWebhook: false, hasChannel: false, hasLinkedChannel: false, hasMessage: false },
    };
  }

  const [totalMessages, deliveryCountsRaw, recentMessages, webhook, channel, link, received] = await Promise.all([
    prisma.message.count({
      where: { organizationId: orgId, createdAt: { gte: since } },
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
        AND "Delivery"."createdAt" >= ${since}
    `,
    prisma.message.findMany({
      where: { organizationId: orgId },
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
    // Outlives the messages, which the retention sweep deletes.
    prisma.usageCounter.findFirst({ where: { organizationId: orgId }, select: { hour: true } }),
  ]);

  const counts = deliveryCountsRaw[0];
  const deliveredCount = counts ? Number(counts.delivered) : 0;
  const failedCount = counts ? Number(counts.failed) : 0;
  const staleCount = counts ? Number(counts.stale) : 0;
  const pendingCount = counts ? Number(counts.pending) : 0;

  return {
    from,
    totalMessages,
    totalDeliveries: deliveredCount + failedCount + staleCount + pendingCount,
    deliveredCount,
    failedCount,
    staleCount,
    pendingCount,
    recentMessages,
    setup: {
      hasWebhook: !!webhook,
      hasChannel: !!channel,
      hasLinkedChannel: !!link,
      hasMessage: recentMessages.length > 0 || !!received,
    },
  };
}
