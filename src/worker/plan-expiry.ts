import { prisma } from "@/lib/db";
import { recordAudit } from "@/lib/audit";
import { isBillingEnabled } from "@/lib/billing/paddle";
import { enforcePlanLimits } from "@/lib/billing/enforce-limits";
import { recordSubscriptionTransition } from "@/lib/billing/subscription-events";
import { logger as rootLogger } from "@/lib/logger";

const logger = rootLogger.child({ component: "worker", task: "plan-expiry" });

const INTERVAL_MS = 60 * 60 * 1000; // 1 hour

/**
 * Writes down what effectivePlan() already applies at read time: a manually set plan past its
 * end date becomes free, with its transition, the plan limits of a Paddle downgrade and one
 * audit row. Every worker instance runs it: the update repeats the read's condition (and the
 * plan/status it read), so a row another worker, a Paddle webhook or an admin changed meanwhile
 * matches nothing and is left alone.
 */
export async function expireManualPlans(): Promise<void> {
  const now = new Date();
  const due = await prisma.subscription.findMany({
    where: { paddleSubscriptionId: null, manualPlanExpiresAt: { lte: now } },
    select: { organizationId: true, plan: true, status: true, organization: { select: { name: true } } },
  });

  for (const sub of due) {
    const { organizationId, plan, status } = sub;
    const expired = await prisma.$transaction(async (tx) => {
      const { count } = await tx.subscription.updateMany({
        where: { organizationId, plan, status, paddleSubscriptionId: null, manualPlanExpiresAt: { lte: now } },
        data: { plan: "free", status: "active", manualPlanExpiresAt: null },
      });
      if (count === 0) return false;
      await recordSubscriptionTransition(tx, {
        organizationId,
        fromPlan: plan,
        toPlan: "free",
        fromStatus: status,
        toStatus: "active",
        occurredAt: now,
        paddleEventId: null,
      });
      await enforcePlanLimits(tx, organizationId);
      return true;
    });
    if (!expired) continue;

    await recordAudit({
      orgId: organizationId,
      actor: { type: "system", label: "Plan expiry" },
      action: "subscription.plan.update",
      target: { type: "project", id: organizationId, name: sub.organization.name },
      metadata: { from: plan, to: "free", reason: "expired" },
      context: {},
    });
    logger.info({ organizationId, from: plan }, "Manual plan expired");
  }
}

export function startPlanExpiry() {
  // Self-hosted has no plans.
  if (!isBillingEnabled()) return;

  async function run() {
    try {
      await expireManualPlans();
    } catch (err) {
      logger.error({ err }, "Plan expiry failed");
    }
  }

  run();
  setInterval(run, INTERVAL_MS);
}
