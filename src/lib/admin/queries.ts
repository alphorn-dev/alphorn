// Cross-tenant reads for the instance admin panel: the only queries not scoped by orgId.
// Import only from src/app/admin/. Every query lists its columns explicitly, so message
// content, channel config, key hashes, OAuth tokens, session tokens/IPs and 2FA secrets
// can never reach a result by accident.
import { z } from "zod";
import { prisma } from "@/lib/db";
import { isBillingEnabled } from "@/lib/billing/paddle";
import { effectivePlan, isPaddleManaged, limitsForSubscription } from "@/lib/billing/subscription";
import { resolveEffectiveLimits } from "@/lib/billing/plans";
import { hasStalledDeliveries } from "@/lib/health";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
export const LIST_LIMIT = 50;
/** The `q` search param of the list pages: a repeated param arrives as an array. */
export const searchTermSchema = z.string().max(200).catch("");

async function messagesSince(since: Date, organizationId?: string) {
  const sum = await prisma.usageCounter.aggregate({
    where: { hour: { gte: since }, ...(organizationId && { organizationId }) },
    _sum: { count: true },
  });
  return sum._sum.count ?? 0;
}

async function messageUsage(organizationId?: string) {
  const now = Date.now();
  const [last24h, last30d] = await Promise.all([
    messagesSince(new Date(now - DAY_MS), organizationId),
    messagesSince(new Date(now - 30 * DAY_MS), organizationId),
  ]);
  return { last24h, last30d };
}

export async function getAdminOverview() {
  const billing = isBillingEnabled();
  const since24h = new Date(Date.now() - DAY_MS);
  const [users, projects, webhooks, channels, messages, deliveries, stalled] = await Promise.all([
    prisma.user.count(),
    prisma.organization.count(),
    prisma.webhook.count({ where: { deletedAt: null } }),
    prisma.channel.count({ where: { deletedAt: null } }),
    messageUsage(),
    prisma.delivery.groupBy({ by: ["status"], where: { createdAt: { gte: since24h } }, _count: { _all: true } }),
    // Rejects after its health-check timeout: the queue state is then unknown, the counts still show.
    hasStalledDeliveries().catch(() => null),
  ]);

  let hosted: { projectsPerPlan: { name: string; count: number }[]; paddleErrors30d: number } | null = null;
  if (billing) {
    const [projectsPerPlan, paddleErrors30d] = await Promise.all([
      getProjectsPerPlan(),
      // The same 30 days as the Paddle events page the tile links to.
      prisma.paddleEvent.count({
        where: { error: { not: null }, createdAt: { gte: new Date(Date.now() - 30 * DAY_MS) } },
      }),
    ]);
    hosted = { projectsPerPlan, paddleErrors30d };
  }

  return {
    totals: { users, projects, webhooks, channels },
    messages,
    deliveries24h: Object.fromEntries(deliveries.map((d) => [d.status, d._count._all])),
    queue: stalled === null ? ("unknown" as const) : stalled ? ("stalled" as const) : ("ok" as const),
    hosted,
  };
}

/**
 * Projects per effective plan (what their limits are), most first. A lapsed Paddle subscription
 * or an expired manual plan counts as free; so does a project without a subscription row.
 */
export async function getProjectsPerPlan() {
  const [projects, subs] = await Promise.all([
    prisma.organization.count(),
    // ponytail: one row per subscription, fine while there are few; group in SQL when there are many.
    prisma.subscription.findMany({
      select: { plan: true, status: true, currentPeriodEnd: true, manualPlanExpiresAt: true, paddleSubscriptionId: true },
    }),
  ]);
  const counts = new Map<string, number>();
  for (const sub of subs) {
    const plan = effectivePlan(sub);
    counts.set(plan, (counts.get(plan) ?? 0) + 1);
  }
  if (projects > subs.length) counts.set("free", (counts.get("free") ?? 0) + projects - subs.length);
  return [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count);
}

export async function searchProjects(q: string) {
  const term = q.trim();
  const projects = await prisma.organization.findMany({
    where: term
      ? {
          OR: [
            { name: { contains: term, mode: "insensitive" } },
            { slug: { contains: term, mode: "insensitive" } },
            { id: term },
          ],
        }
      : undefined,
    select: {
      id: true,
      name: true,
      slug: true,
      createdAt: true,
      subscription: {
        select: { plan: true, status: true, currentPeriodEnd: true, manualPlanExpiresAt: true, paddleSubscriptionId: true },
      },
      _count: { select: { members: true } },
    },
    orderBy: { createdAt: "desc" },
    take: LIST_LIMIT,
  });
  // A project without a row is on the free plan.
  return projects.map(({ subscription, ...p }) => ({ ...p, plan: subscription ? effectivePlan(subscription) : "free" }));
}

export async function searchUsers(q: string) {
  const term = q.trim();
  return prisma.user.findMany({
    where: term
      ? {
          OR: [
            { email: { contains: term, mode: "insensitive" } },
            { name: { contains: term, mode: "insensitive" } },
            { id: term },
          ],
        }
      : undefined,
    select: { id: true, name: true, email: true, emailVerified: true, twoFactorEnabled: true, disabledAt: true, createdAt: true },
    orderBy: { createdAt: "desc" },
    take: LIST_LIMIT,
  });
}

export async function getProjectDetail(orgId: string) {
  const org = await prisma.organization.findUnique({
    where: { id: orgId },
    select: {
      id: true,
      name: true,
      slug: true,
      createdAt: true,
      members: {
        select: { role: true, user: { select: { id: true, name: true, email: true } } },
        orderBy: { createdAt: "asc" },
      },
      _count: {
        select: {
          webhooks: { where: { deletedAt: null } },
          channels: { where: { deletedAt: null } },
        },
      },
    },
  });
  if (!org) return null;

  const [usage, billing] = await Promise.all([messageUsage(orgId), isBillingEnabled() ? billingOf(orgId) : null]);
  return {
    id: org.id,
    name: org.name,
    slug: org.slug,
    createdAt: org.createdAt,
    members: org.members.map((m) => ({ userId: m.user.id, name: m.user.name, email: m.user.email, role: m.role })),
    counts: { webhooks: org._count.webhooks, channels: org._count.channels },
    usage,
    billing,
  };
}

async function billingOf(organizationId: string) {
  const [sub, events] = await Promise.all([
    prisma.subscription.findUnique({
      where: { organizationId },
      select: {
        plan: true,
        status: true,
        currentPeriodEnd: true,
        purchasedPacks: true,
        overrideMessageLimit: true,
        overrideWebhookLimit: true,
        overrideChannelLimit: true,
        overrideRetentionDays: true,
        manualPlanExpiresAt: true,
        paddleSubscriptionId: true,
      },
    }),
    prisma.subscriptionEvent.findMany({
      where: { organizationId },
      select: { id: true, type: true, fromPlan: true, toPlan: true, fromStatus: true, toStatus: true, occurredAt: true },
      orderBy: { occurredAt: "desc" },
      take: LIST_LIMIT,
    }),
  ]);
  // A project without a row is on the free plan.
  const { paddleSubscriptionId, ...rest } = sub ?? {
    plan: "free",
    status: "active",
    currentPeriodEnd: null,
    purchasedPacks: 0,
    overrideMessageLimit: null,
    overrideWebhookLimit: null,
    overrideChannelLimit: null,
    overrideRetentionDays: null,
    manualPlanExpiresAt: null,
    paddleSubscriptionId: null,
  };
  const effective = effectivePlan({ ...rest, paddleSubscriptionId });
  return {
    subscription: { ...rest, effectivePlan: effective, paddleManaged: isPaddleManaged({ ...rest, paddleSubscriptionId }) },
    limits: limitsForSubscription({ ...rest, paddleSubscriptionId }),
    // What an empty override falls back to: the plan's own limits, without overrides or packs.
    planDefaults: resolveEffectiveLimits(effective, {}),
    events,
  };
}

export async function getUserDetail(userId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      name: true,
      email: true,
      emailVerified: true,
      twoFactorEnabled: true,
      disabledAt: true,
      createdAt: true,
      members: { select: { role: true, organization: { select: { id: true, name: true } } } },
      _count: { select: { passkeys: true, sessions: { where: { expiresAt: { gt: new Date() } } } } },
    },
  });
  if (!user) return null;
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    emailVerified: user.emailVerified,
    twoFactorEnabled: user.twoFactorEnabled,
    disabledAt: user.disabledAt,
    createdAt: user.createdAt,
    memberships: user.members.map((m) => ({ organizationId: m.organization.id, name: m.organization.name, role: m.role })),
    activeSessions: user._count.sessions,
    passkeys: user._count.passkeys,
  };
}
