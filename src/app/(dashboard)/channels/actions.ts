"use server";

import { prisma } from "@/lib/db";
import { requireSession, requireOrgSession, requireAdminOrOwner } from "@/lib/auth/server";
import { recordAudit } from "@/lib/audit";
import { withinChannelLimit } from "@/lib/webhook-limit";
import { enforceRateLimit, RateLimitError } from "@/lib/rate-limit";
import { getChannel } from "@/channels";
import { fetchWithTimeout } from "@/channels/fetch";
import { internalServiceFetchOptions } from "@/lib/http/egress";
import { generateChannelId, generatePublicId } from "@/lib/api-key";
import { revalidatePath } from "next/cache";
import { idSchema, resourceNameSchema } from "@/lib/schemas";
import { z } from "zod";
import { runAction, UserError, type ActionResult } from "@/lib/action-result";
import type { Prisma } from "@/generated/prisma/client";
import { isDeepStrictEqual } from "node:util";
import { decryptJson, encryptJson } from "@/lib/crypto/secrets";
import { isExternalDeliveryError, isPermanentChannelError } from "@/channels/errors";

export async function getChannelsForOrg() {
  const session = await requireSession();
  const orgId = session.session.activeOrganizationId;
  if (!orgId) return [];

  // Never return config to members - it holds channel credentials (bot tokens,
  // SMTP passwords, API keys) and this list is shipped to the browser. The
  // config-bearing read (getChannelById) is admin-gated below.
  return prisma.channel.findMany({
    where: { organizationId: orgId, deletedAt: null },
    select: {
      id: true,
      name: true,
      type: true,
      enabled: true,
      createdAt: true,
      webhooks: {
        where: { webhook: { deletedAt: null } },
        select: { webhook: { select: { id: true, name: true } } },
      },
    },
    orderBy: { createdAt: "desc" },
  });
}

const CHANNEL_STATS_DAYS = 30;

const channelTypeSchema = z.string().min(1).max(64);
// Shape only: each handler's configSchema validates the contents.
const channelConfigSchema = z.record(z.string(), z.unknown());

/** Delivery counts and the most recent failure for a channel, last CHANNEL_STATS_DAYS. */
export async function getChannelDeliveryStats(channelId: string) {
  const { orgId } = await requireOrgSession();
  channelId = idSchema.parse(channelId);
  const since = new Date(Date.now() - CHANNEL_STATS_DAYS * 24 * 60 * 60 * 1000);
  const where = { channelId, channel: { organizationId: orgId, deletedAt: null }, createdAt: { gte: since } };

  const [groups, lastFailure] = await Promise.all([
    prisma.delivery.groupBy({ by: ["status"], where, _count: { _all: true } }),
    prisma.delivery.findFirst({
      where: { ...where, status: { in: ["FAILED", "STALE"] } },
      select: { lastError: true, updatedAt: true, messageId: true },
      orderBy: { updatedAt: "desc" },
    }),
  ]);

  const count = (...statuses: string[]) =>
    groups.filter((g) => statuses.includes(g.status)).reduce((n, g) => n + g._count._all, 0);
  const delivered = count("DELIVERED");
  const failed = count("FAILED", "STALE");
  const finished = delivered + failed;
  return {
    days: CHANNEL_STATS_DAYS,
    delivered,
    failed,
    pending: count("PENDING", "PROCESSING"),
    // Rate over finished deliveries only; in-flight ones have no outcome yet.
    successRate: finished > 0 ? Math.round((delivered / finished) * 1000) / 10 : null,
    lastFailure,
  };
}

/** Read-only channel summary for any member: no config (credentials). */
export async function getChannelSummary(id: string) {
  const { orgId } = await requireOrgSession();
  id = idSchema.parse(id);

  return prisma.channel.findFirst({
    where: { id, organizationId: orgId, deletedAt: null },
    select: {
      id: true,
      name: true,
      type: true,
      enabled: true,
      createdAt: true,
      webhooks: {
        where: { webhook: { deletedAt: null } },
        select: { enabled: true, filter: true, webhook: { select: { id: true, name: true, enabled: true } } },
      },
    },
  });
}

export async function getChannelById(id: string) {
  // Returns the full row including config (credentials) - admin/owner only.
  const { orgId } = await requireAdminOrOwner();
  id = idSchema.parse(id);

  const channel = await prisma.channel.findFirst({
    where: { id, organizationId: orgId, deletedAt: null },
  });
  return channel && { ...channel, config: decryptJson(channel.config) };
}

const createChannelSchema = z.object({
  name: resourceNameSchema,
  type: channelTypeSchema,
  config: channelConfigSchema,
});

export async function createChannel(data: {
  name: string;
  type: string;
  config: Record<string, unknown>;
}): Promise<ActionResult> {
  return runAction(async () => {
    const { session, orgId } = await requireAdminOrOwner();
    const input = createChannelSchema.parse(data);

    const handler = getChannel(input.type);
    if (!handler) throw new UserError(`Unknown channel type: ${input.type}`);

    // Persist the parsed config so Zod defaults/coercions (port numbers, default
    // server URLs, HTTP method) are stored, not the raw form strings.
    const config = handler.configSchema.parse(input.config);

    const channel = await withinChannelLimit(orgId, (tx) =>
      tx.channel.create({
        data: {
          id: generateChannelId(),
          name: input.name,
          type: input.type,
          config: encryptJson(config) as Prisma.InputJsonValue,
          organizationId: orgId,
          publicId: crypto.randomUUID(),
        },
      }),
    );

    await recordAudit({
      orgId,
      actor: { type: "user", userId: session.user.id },
      action: "channel.create",
      target: { type: "channel", id: channel.id, name: channel.name },
      metadata: { type: input.type },
    });
    revalidatePath("/channels");
  });
}

// Without its channel the project would silently stop getting failure notifications.
async function assertNotFailureChannel(id: string, orgId: string) {
  const settings = await prisma.organizationSettings.findUnique({
    where: { organizationId: orgId },
    select: { failureNotificationChannelId: true },
  });
  if (settings?.failureNotificationChannelId === id) {
    throw new UserError(
      "This channel receives the project's failure notifications. Choose another channel or None for them in the project settings first.",
    );
  }
}

const updateChannelSchema = z.object({
  name: resourceNameSchema,
  config: channelConfigSchema,
  enabled: z.boolean(),
});

export async function updateChannel(
  id: string,
  data: {
    name: string;
    config: Record<string, unknown>;
    enabled: boolean;
  }
): Promise<ActionResult> {
  return runAction(async () => {
    const { session, orgId } = await requireAdminOrOwner();
    id = idSchema.parse(id);
    const input = updateChannelSchema.parse(data);

    const existing = await prisma.channel.findFirst({
      where: { id, organizationId: orgId, deletedAt: null },
    });
    if (!existing) throw new UserError("Channel not found");

    if (!input.enabled && existing.enabled) await assertNotFailureChannel(existing.id, orgId);

    const handler = getChannel(existing.type);
    if (!handler) throw new Error(`Unknown channel type: ${existing.type}`);
    const config = handler.configSchema.parse(input.config);

    const save = (tx: Prisma.TransactionClient) =>
      tx.channel.update({
        where: { id: existing.id },
        data: {
          name: input.name,
          config: encryptJson(config) as Prisma.InputJsonValue,
          enabled: input.enabled,
        },
      });
    // Re-enabling must respect the plan limit.
    if (input.enabled && !existing.enabled) await withinChannelLimit(orgId, save, existing.id);
    else await save(prisma);

    // Field names only, never values: the config holds credentials.
    const changed = [
      input.name !== existing.name && "name",
      !isDeepStrictEqual(decryptJson(existing.config), config) && "config",
      input.enabled !== existing.enabled && "enabled",
    ].filter((f) => f !== false);
    if (changed.length > 0) {
      await recordAudit({
        orgId,
        actor: { type: "user", userId: session.user.id },
        action: "channel.update",
        target: { type: "channel", id: existing.id, name: input.name },
        metadata: { changed },
      });
    }
    revalidatePath("/channels");
  });
}

export async function deleteChannel(id: string): Promise<ActionResult> {
  return runAction(async () => {
    const { session, orgId } = await requireAdminOrOwner();
    id = idSchema.parse(id);

    const existing = await prisma.channel.findFirst({
      where: { id, organizationId: orgId, deletedAt: null },
      select: { id: true, name: true },
    });
    if (!existing) throw new UserError("Channel not found");
    await assertNotFailureChannel(existing.id, orgId);

    // Soft delete: a hard delete cascades through Delivery and wipes history
    // (same reasoning as the Webhook soft delete). Drop the webhook links so the
    // channel disappears from routing and the webhook cache immediately. The
    // config (credentials) is wiped: the worker never sends to a deleted channel.
    await prisma.$transaction([
      prisma.webhookChannel.deleteMany({
        where: { channelId: existing.id, channel: { organizationId: orgId } },
      }),
      prisma.channel.update({
        where: { id: existing.id },
        data: { deletedAt: new Date(), enabled: false, config: {} },
      }),
    ]);
    await recordAudit({
      orgId,
      actor: { type: "user", userId: session.user.id },
      action: "channel.delete",
      target: { type: "channel", id: existing.id, name: existing.name },
    });
    revalidatePath("/channels");
    revalidatePath("/webhooks");
  });
}

// Per project. A test sends to any target the caller enters, also without saving a channel.
const CHANNEL_TESTS_PER_MINUTE = 20;

// The provider's own error (bad token, unknown chat, 4xx body) is what the
// user needs to fix the config, so it is returned instead of masked. Cut to
// the 200 characters showError() still displays. Our own bugs stay thrown.
async function runChannelTest(orgId: string, test: () => Promise<void>) {
  try {
    await enforceRateLimit(`app:channelTest:${orgId}`, CHANNEL_TESTS_PER_MINUTE, 60_000);
  } catch (err) {
    if (err instanceof RateLimitError) throw new UserError("Too many channel tests, try again in a minute");
    throw err;
  }
  try {
    await test();
  } catch (err) {
    if (err instanceof Error && (isPermanentChannelError(err) || isExternalDeliveryError(err))) {
      throw new UserError(err.message.slice(0, 200));
    }
    throw err;
  }
}

const testChannelConfigSchema = z.object({
  type: channelTypeSchema,
  config: channelConfigSchema,
});

export async function testChannelConfig(data: {
  type: string;
  config: Record<string, unknown>;
}): Promise<ActionResult> {
  return runAction(async () => {
    const { orgId } = await requireAdminOrOwner();
    const input = testChannelConfigSchema.parse(data);

    const handler = getChannel(input.type);
    if (!handler) throw new UserError(`Unknown channel type: ${input.type}`);
    const test = handler.test;
    if (!test) throw new UserError("This channel does not support testing");

    const parsed = handler.configSchema.parse(input.config);
    await runChannelTest(orgId, () => test(parsed));
  });
}

export async function testChannel(id: string): Promise<ActionResult> {
  return runAction(async () => {
    const { orgId } = await requireAdminOrOwner();
    id = idSchema.parse(id);

    const channel = await prisma.channel.findFirst({
      where: { id, organizationId: orgId, deletedAt: null },
    });
    if (!channel) throw new UserError("Channel not found");

    const handler = getChannel(channel.type);
    if (!handler) throw new Error(`Unknown channel type: ${channel.type}`);
    const test = handler.test;
    if (!test) throw new UserError("This channel does not support testing");

    const config = handler.configSchema.parse(decryptJson(channel.config));
    await runChannelTest(orgId, () => test(config));
  });
}

/**
 * Open streams of an SSE channel, null when this process cannot know. With SSE_MODE=standalone the
 * SSE server holds them all. Otherwise they are in the memory of the process that serves them:
 * `thisInstanceOnly`, another instance may have more.
 */
export async function getSseConnectionCount(
  channelId: string,
): Promise<{ count: number; thisInstanceOnly: boolean } | null> {
  const session = await requireSession();
  const orgId = session.session.activeOrganizationId;
  if (!orgId) return null;
  channelId = idSchema.parse(channelId);

  const channel = await prisma.channel.findFirst({
    where: { id: channelId, organizationId: orgId, type: "sse", deletedAt: null },
  });
  if (!channel) return null;

  if (process.env.SSE_MODE === "standalone") {
    const { SSE_SERVER_URL, SSE_INTERNAL_SECRET } = process.env;
    if (!SSE_SERVER_URL || !SSE_INTERNAL_SECRET) return null; // only the worker needs the URL
    try {
      const res = await fetchWithTimeout(
        `${SSE_SERVER_URL}/connections/${encodeURIComponent(channel.publicId)}`,
        { ...internalServiceFetchOptions(), headers: { Authorization: `Bearer ${SSE_INTERNAL_SECRET}` } },
        3_000,
      );
      const body = z.object({ count: z.number() }).safeParse(await res.json());
      return res.ok && body.success ? { count: body.data.count, thisInstanceOnly: false } : null;
    } catch {
      return null; // polled every few seconds: a down or older SSE server only hides the count
    }
  }

  const { getConnectionCount } = await import("@/lib/sse/connection-registry");
  return { count: getConnectionCount(channel.publicId), thisInstanceOnly: true };
}

/**
 * New stream URL for an SSE channel. The old URL stops working: new connections get 404, open
 * streams get no further messages (they are keyed by the publicId, see connection-registry).
 */
export async function regenerateChannelPublicId(channelId: string): Promise<ActionResult<string>> {
  return runAction(async () => {
    const { session, orgId } = await requireAdminOrOwner();
    channelId = idSchema.parse(channelId);

    const existing = await prisma.channel.findFirst({
      where: { id: channelId, organizationId: orgId, type: "sse", deletedAt: null },
      select: { id: true, name: true },
    });
    if (!existing) throw new UserError("Channel not found");

    const channel = await prisma.channel.update({
      where: { id: existing.id },
      data: { publicId: generatePublicId() },
      select: { publicId: true },
    });
    await recordAudit({
      orgId,
      actor: { type: "user", userId: session.user.id },
      action: "channel.public_id.regenerate",
      target: { type: "channel", id: existing.id, name: existing.name },
    });
    revalidatePath(`/channels/${existing.id}/edit`);
    return channel.publicId;
  });
}
