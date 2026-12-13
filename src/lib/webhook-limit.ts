import { prisma } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";
import { getOrgLimits } from "@/lib/billing/subscription";
import { UserError } from "@/lib/action-result";

type Create<T> = (tx: Prisma.TransactionClient) => Promise<T>;

/**
 * Runs `create` after the plan's limit check in one transaction (hosted only; self-hosted
 * has no limits). A per-project advisory lock serializes concurrent creates, so parallel
 * requests cannot all pass the count.
 */
async function withinLimit<T>(orgId: string, kind: "webhooks" | "channels", create: Create<T>): Promise<T> {
  // Resolved before the transaction: it uses the global client, and waiting for a second
  // pool connection while holding the lock would starve the pool under parallel requests.
  const limit = (await getOrgLimits(orgId))?.[kind] ?? null;
  return prisma.$transaction(async (tx) => {
    if (limit !== null) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${orgId}::text))`;
      const where = { organizationId: orgId, deletedAt: null };
      const count =
        kind === "webhooks" ? await tx.webhook.count({ where }) : await tx.channel.count({ where });
      if (count >= limit) {
        const noun = kind === "webhooks" ? "Webhook" : "Channel";
        throw new UserError(`${noun} limit reached (${limit}). Upgrade your plan for more.`);
      }
    }
    return create(tx);
  });
}

export const withinWebhookLimit = <T>(orgId: string, create: Create<T>) =>
  withinLimit(orgId, "webhooks", create);

export const withinChannelLimit = <T>(orgId: string, create: Create<T>) =>
  withinLimit(orgId, "channels", create);
