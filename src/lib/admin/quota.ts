// Cross-tenant read for the instance admin overview: projects close to their message quota.
// Import only from src/app/admin/. Limit and period come from the same functions the receiver
// enforces with, so the admin number matches what a project hits.
import { prisma } from "@/lib/db";
import { isBillingEnabled } from "@/lib/billing/paddle";
import { getPlanLimits } from "@/lib/billing/plans";
import {
  countMessagesInPeriod,
  effectivePlan,
  limitsForSubscription,
  usagePeriodStart,
} from "@/lib/billing/subscription";

// 80 %, in integers so the boundary is exact.
const isNear = (used: number, limit: number) => used * 5 >= limit * 4;
const SHOWN = 20;
// ponytail: candidate cap. With more than 200 projects above the coarse threshold, those with
// the lowest window totals are dropped even if their own limit is small; raise the cap or move
// the per-period sum into one SQL query when that happens.
const CANDIDATES = 200;
// A usage period is the calendar month or a Paddle period, which runs on past its end while a
// past_due payment is retried, so no fixed span covers every start. Sum over everything the
// hosted retention sweep keeps (62 days of usage counters, src/worker/retention.ts): an older
// period start then loses only usage that is deleted anyway.
const WINDOW_MS = 62 * 24 * 3_600_000;

const SUBSCRIPTION_FIELDS = {
  plan: true,
  status: true,
  currentPeriodStart: true,
  currentPeriodEnd: true,
  manualPlanExpiresAt: true,
  paddleSubscriptionId: true,
  purchasedPacks: true,
  overrideMessageLimit: true,
  overrideWebhookLimit: true,
  overrideChannelLimit: true,
  overrideRetentionDays: true,
} as const;

// A project without a subscription row is on the free plan.
const FREE = {
  plan: "free",
  status: "active",
  currentPeriodStart: null,
  currentPeriodEnd: null,
  manualPlanExpiresAt: null,
  paddleSubscriptionId: null,
  purchasedPacks: 0,
  overrideMessageLimit: null,
  overrideWebhookLimit: null,
  overrideChannelLimit: null,
  overrideRetentionDays: null,
};

export interface NearLimitProject {
  id: string;
  name: string;
  plan: string;
  used: number;
  limit: number;
  ratio: number;
  periodEnd: Date;
}

/**
 * Top projects by share of their message quota used in their current period, 80 % and up.
 * Empty when billing is off (self-hosted has no limits).
 *
 * Shape: one grouped sum over the retained usage window (every period's retained usage lies
 * inside it, so it is an upper bound) keeps projects that could reach 80 % of the smallest plan, plus projects whose
 * override is below that plan; one query loads their subscriptions; only candidates whose
 * upper bound reaches 80 % of their own limit get the exact per-period sum.
 */
export async function getProjectsNearLimit(): Promise<NearLimitProject[]> {
  if (!isBillingEnabled()) return [];

  // Free is the smallest plan and the fallback for unknown ones; packs only add to it, so
  // only an override can go lower.
  const smallest = getPlanLimits("free").messages;
  const [busy, overridden] = await Promise.all([
    prisma.usageCounter.groupBy({
      by: ["organizationId"],
      where: { hour: { gte: new Date(Date.now() - WINDOW_MS) } },
      _sum: { count: true },
      having: { count: { _sum: { gte: Math.ceil((smallest * 4) / 5) } } },
      orderBy: { _sum: { count: "desc" } },
      take: CANDIDATES,
    }),
    prisma.subscription.findMany({
      where: { overrideMessageLimit: { gte: 0, lt: smallest } },
      select: { organizationId: true },
      take: CANDIDATES,
    }),
  ]);

  const upperBound = new Map(busy.map((b) => [b.organizationId, b._sum.count ?? 0]));
  // A project missing from a full candidate list may have been cut, so its bound is unknown.
  const missing = busy.length < CANDIDATES ? Math.ceil((smallest * 4) / 5) - 1 : Infinity;
  const ids = [...new Set([...upperBound.keys(), ...overridden.map((o) => o.organizationId)])];
  if (ids.length === 0) return [];

  const orgs = await prisma.organization.findMany({
    where: { id: { in: ids } },
    select: { id: true, name: true, subscription: { select: SUBSCRIPTION_FIELDS } },
  });

  const rows = await Promise.all(
    orgs.map(async (org): Promise<NearLimitProject | null> => {
      const sub = org.subscription ?? FREE;
      const limit = limitsForSubscription(sub).messages;
      if (limit === null || !isNear(upperBound.get(org.id) ?? missing, limit)) return null;

      const start = usagePeriodStart(sub);
      const used = await countMessagesInPeriod(org.id, start);
      if (!isNear(used, limit) || used === 0) return null;

      const paddlePeriod = sub.currentPeriodStart?.getTime() === start.getTime();
      return {
        id: org.id,
        name: org.name,
        plan: effectivePlan(sub),
        used,
        limit,
        ratio: used / Math.max(limit, 1),
        periodEnd:
          paddlePeriod && sub.currentPeriodEnd
            ? sub.currentPeriodEnd
            : new Date(start.getFullYear(), start.getMonth() + 1, 1),
      };
    }),
  );

  return rows
    .filter((r) => r !== null)
    .sort((a, b) => b.ratio - a.ratio)
    .slice(0, SHOWN);
}
