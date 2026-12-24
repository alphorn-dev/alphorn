import type { Prisma } from "@/generated/prisma/client";
import { logger } from "@/lib/logger";
import { limitsForSubscription } from "./subscription";

const log = logger.child({ component: "billing" });

// On a plan downgrade, soft-disable the oldest-kept webhooks/channels that
// exceed the new plan's limit. A no-op when the plan allows more than is
// currently enabled (upgrades, steady-state) because the skip() returns no
// rows. Runs inside the caller's transaction (the Paddle webhook's included:
// no statement here may fail).
export async function enforcePlanLimits(tx: Prisma.TransactionClient, organizationId: string) {
  const sub = await tx.subscription.findUnique({
    where: { organizationId },
  });
  if (!sub) return;

  const limits = limitsForSubscription(sub);

  if (limits.webhooks !== null) {
    const excess = await tx.webhook.findMany({
      where: { organizationId, enabled: true, deletedAt: null },
      orderBy: { createdAt: "asc" },
      skip: limits.webhooks,
      select: { id: true },
    });
    if (excess.length > 0) {
      await tx.webhook.updateMany({
        where: { id: { in: excess.map((w) => w.id) } },
        data: { enabled: false },
      });
      log.info(
        { organizationId, count: excess.length, limit: limits.webhooks },
        "Disabled over-quota webhooks after plan change",
      );
    }
  }

  if (limits.channels !== null) {
    const excess = await tx.channel.findMany({
      where: { organizationId, enabled: true, deletedAt: null },
      orderBy: { createdAt: "asc" },
      skip: limits.channels,
      select: { id: true },
    });
    if (excess.length > 0) {
      await tx.channel.updateMany({
        where: { id: { in: excess.map((c) => c.id) } },
        data: { enabled: false },
      });
      log.info(
        { organizationId, count: excess.length, limit: limits.channels },
        "Disabled over-quota channels after plan change",
      );
    }
  }
}
