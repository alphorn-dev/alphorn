import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "../db";
import { isBillingEnabled } from "../billing/paddle";
import { FREE_PROJECT_LIMIT } from "../billing/plans";
import { effectivePlan } from "../billing/subscription";

// Hosted: a user may own FREE_PROJECT_LIMIT projects on the free plan, or the free quota
// multiplies with every new project. Checked wherever someone becomes an owner.

export const NEW_OWNER_AT_LIMIT = `This person already owns ${FREE_PROJECT_LIMIT} projects on the free plan. Upgrade this project first, or ask them to upgrade or delete one of theirs.`;

type Tx = Prisma.TransactionClient;

const PLAN_FIELDS = {
  subscription: {
    select: { plan: true, status: true, currentPeriodEnd: true, manualPlanExpiresAt: true, paddleSubscriptionId: true },
  },
} as const;

const isFree = (org: { subscription: Parameters<typeof effectivePlan>[0] | null }) =>
  !org.subscription || effectivePlan(org.subscription) === "free";

/** Free projects the user owns, without `exceptOrgId`. */
async function freeProjects(userId: string, exceptOrgId: string | undefined, db: Tx): Promise<number> {
  const owned = await db.member.findMany({
    where: { userId, role: "owner", ...(exceptOrgId && { organizationId: { not: exceptOrgId } }) },
    select: { organization: { select: PLAN_FIELDS } },
  });
  return owned.filter((m) => isFree(m.organization)).length;
}

/** Whether the user may not own another free project. */
export async function atFreeProjectLimit(userId: string): Promise<boolean> {
  return isBillingEnabled() && (await freeProjects(userId, undefined, prisma)) >= FREE_PROJECT_LIMIT;
}

/** Whether this project would be one free project too many for the user. Paid projects never are. */
export async function exceedsFreeProjectLimit(userId: string, orgId: string, db: Tx = prisma): Promise<boolean> {
  if (!isBillingEnabled()) return false;
  const org = await db.organization.findUnique({ where: { id: orgId }, select: PLAN_FIELDS });
  return !!org && isFree(org) && (await freeProjects(userId, orgId, db)) >= FREE_PROJECT_LIMIT;
}

/** Serializes the ways one user becomes an owner, so parallel requests cannot all pass the count. */
export async function lockOwnedProjects(tx: Tx, userId: string): Promise<void> {
  if (isBillingEnabled()) await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${userId}::text))`;
}

/**
 * Better Auth creates a project outside any transaction of ours, so parallel requests can all
 * pass atFreeProjectLimit(). Each one looks again here, one at a time, and takes its own project
 * back when it was one too many. True when it did.
 */
export async function undoExcessProject(userId: string, orgId: string): Promise<boolean> {
  if (!isBillingEnabled()) return false;
  return prisma.$transaction(async (tx) => {
    await lockOwnedProjects(tx, userId);
    if (!(await exceedsFreeProjectLimit(userId, orgId, tx))) return false;
    await tx.organization.delete({ where: { id: orgId } });
    return true;
  });
}
