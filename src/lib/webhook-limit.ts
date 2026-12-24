import { prisma } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";
import { getOrgLimits } from "@/lib/billing/subscription";
import { UserError } from "@/lib/action-result";

type Run<T> = (tx: Prisma.TransactionClient) => Promise<T>;

/**
 * Runs `run` after the plan's limit check in one transaction (hosted only; self-hosted
 * has no limits). A per-project advisory lock serializes concurrent creates and re-enables, so
 * parallel requests cannot all pass the count. Creating counts every row; re-enabling
 * (`enableId`) counts the other enabled ones, like enforcePlanLimits on a downgrade.
 */
async function withinLimit<T>(
  orgId: string,
  kind: "webhooks" | "channels",
  run: Run<T>,
  enableId?: string,
): Promise<T> {
  // Resolved before the transaction: it uses the global client, and waiting for a second
  // pool connection while holding the lock would starve the pool under parallel requests.
  const limit = (await getOrgLimits(orgId))?.[kind] ?? null;
  return prisma.$transaction(async (tx) => {
    if (limit !== null) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${orgId}::text))`;
      const where = {
        organizationId: orgId,
        deletedAt: null,
        ...(enableId !== undefined && { enabled: true, id: { not: enableId } }),
      };
      const count =
        kind === "webhooks" ? await tx.webhook.count({ where }) : await tx.channel.count({ where });
      if (count >= limit) {
        const noun = kind === "webhooks" ? "Webhook" : "Channel";
        if (enableId !== undefined) {
          throw new UserError(
            `${noun} limit reached (${limit} enabled). Upgrade your plan or disable another ${noun.toLowerCase()}.`,
          );
        }
        throw new UserError(`${noun} limit reached (${limit}). Upgrade your plan for more.`);
      }
    }
    return run(tx);
  });
}

export const withinWebhookLimit = <T>(orgId: string, run: Run<T>, enableId?: string) =>
  withinLimit(orgId, "webhooks", run, enableId);

export const withinChannelLimit = <T>(orgId: string, run: Run<T>, enableId?: string) =>
  withinLimit(orgId, "channels", run, enableId);
