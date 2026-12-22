// Cross-tenant admin mutations. Called only from src/app/admin/actions.ts, after
// requireInstanceAdmin(), the rate limit and input validation.
import { prisma } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";
import { UserError } from "@/lib/action-result";
import { recordAudit } from "@/lib/audit";
import { instanceAdminEmails, isInstanceAdmin } from "@/lib/auth/instance-admin";
import { isBillingEnabled } from "@/lib/billing/paddle";
import { enforcePlanLimits } from "@/lib/billing/enforce-limits";
import { isPaddleManaged } from "@/lib/billing/subscription";
import { logger } from "@/lib/logger";
import type { PlanId } from "@/lib/billing/plans";
import { recordSubscriptionTransition } from "@/lib/billing/subscription-events";
import { requestContext, security } from "@/lib/security";
import type { AdminActionName } from "./admin-actions";
import { resetSecondFactor } from "./reset-second-factor";

const OVERRIDE_FIELDS = [
  "overrideMessageLimit",
  "overrideWebhookLimit",
  "overrideChannelLimit",
  "overrideRetentionDays",
] as const;

/** null = plan default, -1 = unlimited, otherwise a positive limit. */
type LimitOverrides = Record<(typeof OVERRIDE_FIELDS)[number], number | null>;

type Target = { type: "project" | "user"; id: string; name: string };

/**
 * The operator log: one AdminAction row per successful admin change, next to (never instead of)
 * the tenant's audit row. Same metadata rules as the audit log: no secrets, tokens or config
 * values.
 */
async function insertAdminAction(
  db: Prisma.TransactionClient,
  adminId: string,
  action: AdminActionName,
  target: Target,
  metadata?: Prisma.InputJsonObject,
) {
  const admin = await db.user.findUniqueOrThrow({ where: { id: adminId }, select: { email: true } });
  await db.adminAction.create({
    data: {
      adminUserId: adminId,
      adminEmail: admin.email,
      action,
      targetType: target.type,
      targetId: target.id,
      targetName: target.name,
      metadata,
    },
  });
}

/** For project changes, next to recordAudit: like it, never throws, the change has already happened. */
async function recordAdminAction(
  adminId: string,
  action: AdminActionName,
  target: Target,
  metadata?: Prisma.InputJsonObject,
) {
  try {
    await insertAdminAction(prisma, adminId, action, target, metadata);
  } catch (err) {
    logger.error({ component: "admin", adminId, action, targetId: target.id, err }, "Admin action log insert failed");
  }
}

function requireBilling() {
  if (!isBillingEnabled()) throw new UserError("Billing is not enabled on this instance");
}

export async function setLimitOverrides(adminId: string, orgId: string, overrides: LimitOverrides) {
  requireBilling();
  const org = await prisma.organization.findUnique({
    where: { id: orgId },
    select: {
      name: true,
      subscription: {
        select: {
          overrideMessageLimit: true,
          overrideWebhookLimit: true,
          overrideChannelLimit: true,
          overrideRetentionDays: true,
        },
      },
    },
  });
  if (!org) throw new UserError("Project not found");
  const before = org.subscription;
  const changed = OVERRIDE_FIELDS.filter((f) => (before?.[f] ?? null) !== overrides[f]);
  if (changed.length === 0) return;

  // A free project may have no Subscription row.
  // With the limits enforced, so a lowered override disables what exceeds it, as a downgrade does.
  await prisma.$transaction(async (tx) => {
    await tx.subscription.upsert({
      where: { organizationId: orgId },
      create: { organizationId: orgId, plan: "free", status: "active", ...overrides },
      update: overrides,
    });
    await enforcePlanLimits(tx, orgId);
  });

  await recordAudit({
    orgId,
    actor: { type: "admin", userId: adminId },
    action: "subscription.override.update",
    target: { type: "project", id: orgId, name: org.name },
    metadata: { changed, ...overrides },
  });
  await recordAdminAction(
    adminId,
    "subscription.override.update",
    { type: "project", id: orgId, name: org.name },
    Object.fromEntries(changed.map((f) => [f, overrides[f]])),
  );
}

/**
 * `expiresAt`: when the plan ends (the worker's plan-expiry job then sets free); null = no end.
 * The free plan never has one. Also enforces the new plan's limits, so a manual downgrade
 * disables what exceeds it, as a Paddle downgrade does.
 */
export async function setManualPlan(adminId: string, orgId: string, plan: PlanId, expiresAt: Date | null) {
  requireBilling();
  const manualPlanExpiresAt = plan === "free" ? null : expiresAt;
  const result = await prisma.$transaction(async (tx) => {
    const org = await tx.organization.findUnique({
      where: { id: orgId },
      select: {
        name: true,
        subscription: { select: { plan: true, status: true, currentPeriodEnd: true, paddleSubscriptionId: true, manualPlanExpiresAt: true } },
      },
    });
    if (!org) throw new UserError("Project not found");
    const sub = org.subscription;
    if (sub && isPaddleManaged(sub)) throw new UserError("This subscription is managed by Paddle");
    // A missing row is an active free plan without an end date.
    const unchanged =
      (sub?.plan ?? "free") === plan &&
      (sub?.status ?? "active") === "active" &&
      (sub?.manualPlanExpiresAt?.getTime() ?? null) === (manualPlanExpiresAt?.getTime() ?? null);
    if (unchanged) return null;

    if (sub) {
      // The condition is in the write, so a Paddle webhook that lands after the read above is not overwritten.
      const { count } = await tx.subscription.updateMany({
        where: { organizationId: orgId, paddleSubscriptionId: sub.paddleSubscriptionId, status: sub.status },
        data: {
          plan,
          status: "active",
          manualPlanExpiresAt,
          // Release an ended Paddle subscription with its period, or usage would count from that period on.
          ...(sub.paddleSubscriptionId
            ? { paddleSubscriptionId: null, currentPeriodStart: null, currentPeriodEnd: null, purchasedPacks: 0 }
            : {}),
        },
      });
      if (count === 0) throw new UserError("This subscription is managed by Paddle");
    } else {
      // ponytail: a Paddle webhook creating the row at this moment fails this create on the unique key (rolled back).
      await tx.subscription.create({ data: { organizationId: orgId, plan, status: "active", manualPlanExpiresAt } });
    }
    // A missing row counts as an active free plan, so this is plan_changed, not created.
    await recordSubscriptionTransition(tx, {
      organizationId: orgId,
      fromPlan: sub?.plan ?? "free",
      toPlan: plan,
      fromStatus: sub?.status ?? "active",
      toStatus: "active",
      occurredAt: new Date(),
      paddleEventId: null,
    });
    await enforcePlanLimits(tx, orgId);
    return { name: org.name, from: sub?.plan ?? "free" };
  });
  if (!result) return;
  const { name, from } = result;

  await recordAudit({
    orgId,
    actor: { type: "admin", userId: adminId },
    action: "subscription.plan.update",
    target: { type: "project", id: orgId, name },
    metadata: { from, to: plan, expiresAt: manualPlanExpiresAt?.toISOString() ?? null },
  });
  await recordAdminAction(
    adminId,
    "subscription.plan.update",
    { type: "project", id: orgId, name },
    { from, to: plan, expiresAt: manualPlanExpiresAt?.toISOString() ?? null },
  );
}

async function requireUser(userId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, name: true, email: true, emailVerified: true, disabledAt: true },
  });
  if (!user) throw new UserError("User not found");
  return user;
}

/**
 * A user-level admin action: the change and its operator-log row in one transaction, so no
 * lock, reset or verification exists without its row. These actions have no project log: they
 * also go to the app log and Pulseward, ids only, no email.
 */
async function userAction<T>(
  adminId: string,
  action: AdminActionName,
  user: { id: string; name: string },
  change: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  const result = await prisma.$transaction(async (tx) => {
    const changed = await change(tx);
    await insertAdminAction(tx, adminId, action, { type: "user", id: user.id, name: user.name });
    return changed;
  });
  logger.child({ component: "admin" }).info({ adminId, action, targetUserId: user.id }, "Instance admin user action");
  void security.adminAction({
    userId: adminId,
    action,
    target: `user:${user.id}`,
    severity: "high",
    ...(await requestContext()),
  });
  return result;
}

export async function resetUserSecondFactor(adminId: string, userId: string) {
  const user = await requireUser(userId);
  return userAction(adminId, "admin.user.reset_2fa", user, (tx) => resetSecondFactor(userId, tx));
}

export async function signOutEverywhere(adminId: string, userId: string) {
  const user = await requireUser(userId);
  await userAction(adminId, "admin.user.sign_out_everywhere", user, (tx) =>
    tx.session.deleteMany({ where: { userId } }),
  );
}

export async function markEmailVerified(adminId: string, userId: string) {
  const user = await requireUser(userId);
  // A verified listed address IS an instance admin: that proof must come from the mailbox or the
  // identity provider, never from a support click for whoever registered the address first.
  if (instanceAdminEmails().has(user.email.toLowerCase())) {
    throw new UserError("Addresses on the instance admin list are verified by email link or OAuth sign-in only");
  }
  await userAction(adminId, "admin.user.verify_email", user, (tx) =>
    tx.user.update({ where: { id: userId }, data: { emailVerified: true } }),
  );
}

/**
 * Locks the account out: assertSignInAllowed refuses every new session while disabledAt is
 * set. Never your own account or another instance admin, so admins cannot lock each other (or
 * the last of them) out. An unverified account on a listed address is no admin and can be locked.
 */
export async function lockUser(adminId: string, userId: string) {
  if (userId === adminId) throw new UserError("You cannot lock your own account");
  const user = await requireUser(userId);
  if (isInstanceAdmin(user)) throw new UserError("Instance admin accounts cannot be locked");
  // Before the "already locked" refusal: a retry after a failed delete still removes the sessions.
  if (user.disabledAt) {
    await prisma.session.deleteMany({ where: { userId } });
    throw new UserError("This account is already locked");
  }
  await userAction(adminId, "admin.user.lock", user, async (tx) => {
    // The condition again: of two concurrent locks only one writes its row.
    const { count } = await tx.user.updateMany({
      where: { id: userId, disabledAt: null },
      data: { disabledAt: new Date() },
    });
    if (count === 0) throw new UserError("This account is already locked");
  });
  // After the lock has committed, not in one transaction with it: a sign-in that passed the
  // check before the lock and commits its session after this delete sees the lock in
  // reportSignIn (security-hooks.ts) and removes that session there.
  await prisma.session.deleteMany({ where: { userId } });
}

export async function unlockUser(adminId: string, userId: string) {
  const user = await requireUser(userId);
  await userAction(adminId, "admin.user.unlock", user, async (tx) => {
    const { count } = await tx.user.updateMany({
      where: { id: userId, disabledAt: { not: null } },
      data: { disabledAt: null },
    });
    if (count === 0) throw new UserError("This account is not locked");
  });
}
