"use server";

import { prisma } from "@/lib/db";
import { requireSession, requireOrgSession, requireAdminOrOwner } from "@/lib/auth/server";
import { recordAudit } from "@/lib/audit";
import { getOrgLimits } from "@/lib/billing/subscription";
import { withinChannelLimit } from "@/lib/webhook-limit";
import { getChannel } from "@/channels";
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

    // Re-enabling must respect the plan limit enforcePlanLimits applies on
    // downgrade (counted over enabled rows, unlike creation).
    if (input.enabled && !existing.enabled) {
      const limits = await getOrgLimits(orgId);
      if (limits?.channels !== null && limits?.channels !== undefined) {
        const enabledCount = await prisma.channel.count({
          where: { organizationId: orgId, enabled: true, deletedAt: null },
        });
        if (enabledCount >= limits.channels) {
          throw new UserError(
            `Channel limit reached (${limits.channels} enabled). Upgrade your plan or disable another channel.`,
          );
        }
      }
    }

    const handler = getChannel(existing.type);
    if (!handler) throw new Error(`Unknown channel type: ${existing.type}`);
    const config = handler.configSchema.parse(input.config);

    await prisma.channel.update({
      where: { id: existing.id },
      data: {
        name: input.name,
        config: encryptJson(config) as Prisma.InputJsonValue,
        enabled: input.enabled,
      },
    });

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

// The provider's own error (bad token, unknown chat, 4xx body) is what the
// user needs to fix the config, so it is returned instead of masked. Cut to
// the 200 characters showError() still displays. Our own bugs stay thrown.
async function runChannelTest(test: () => Promise<void>) {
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
    await requireAdminOrOwner();
    const input = testChannelConfigSchema.parse(data);

    const handler = getChannel(input.type);
    if (!handler) throw new UserError(`Unknown channel type: ${input.type}`);
    const test = handler.test;
    if (!test) throw new UserError("This channel does not support testing");

    const parsed = handler.configSchema.parse(input.config);
    await runChannelTest(() => test(parsed));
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
    await runChannelTest(() => test(config));
  });
}

export async function getSseConnectionCount(channelId: string): Promise<number> {
  const session = await requireSession();
  const orgId = session.session.activeOrganizationId;
  if (!orgId) return 0;
  channelId = idSchema.parse(channelId);

  const channel = await prisma.channel.findFirst({
    where: { id: channelId, organizationId: orgId, type: "sse", deletedAt: null },
  });
  if (!channel) return 0;

  const { getConnectionCount } = await import("@/lib/sse/connection-registry");
  return getConnectionCount(channel.publicId);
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
