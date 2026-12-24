"use server";

import { z } from "zod";
import { requireAdminOrOwner } from "@/lib/auth/server";
import { prisma } from "@/lib/db";
import { getPaddle, isBillingEnabled } from "@/lib/billing/paddle";
import { paddleEnv } from "@/lib/billing/env";
import {
  getOrCreateSubscription,
  countMessagesInPeriod,
  usagePeriodStart,
  limitsForSubscription,
  effectivePlan,
} from "@/lib/billing/subscription";
import {
  getPaddlePriceId,
  getMessagePackPriceId,
  type PlanId,
} from "@/lib/billing/plans";
import { signCheckout } from "@/lib/billing/checkout-signature";
import { recordAudit } from "@/lib/audit";
import { runAction, UserError, type ActionResult } from "@/lib/action-result";

// Plans sold through Paddle checkout.
const checkoutPlanSchema = z.enum(["pro", "business"], { error: "Invalid plan" });

/**
 * The Paddle customer of the signed-in user. Resolved here and signed into the checkout, because
 * whoever is bound to a project can be opened in its billing portal: an email typed in the
 * browser must not decide that. Paddle keeps one customer per email, so it is reused.
 */
async function paddleCustomerIdOf(user: { email: string; emailVerified: boolean }): Promise<string> {
  const paddle = getPaddle();
  if (!paddle) throw new UserError("Billing not configured");
  if (!user.emailVerified) throw new UserError("Verify your email address first");
  const [existing] = await paddle.customers.list({ email: [user.email] }).next();
  return (existing ?? (await paddle.customers.create({ email: user.email }))).id;
}

export async function getBillingData() {
  const { orgId } = await requireAdminOrOwner();

  const billingEnabled = isBillingEnabled();
  const env = billingEnabled ? paddleEnv() : null;
  const sub = await getOrCreateSubscription(orgId);
  const limits = limitsForSubscription(sub);

  const [messageCount, webhookCount, channelCount] = await Promise.all([
    countMessagesInPeriod(orgId, usagePeriodStart(sub)),
    prisma.webhook.count({ where: { organizationId: orgId, deletedAt: null } }),
    prisma.channel.count({ where: { organizationId: orgId, deletedAt: null } }),
  ]);

  return {
    billingEnabled,
    paddleClientToken: env?.NEXT_PUBLIC_PADDLE_CLIENT_TOKEN ?? null,
    paddleEnvironment: env?.NEXT_PUBLIC_PADDLE_ENVIRONMENT ?? "production",
    plan: sub.plan,
    status: sub.status,
    currentPeriodStart: sub.currentPeriodStart?.toISOString() ?? null,
    currentPeriodEnd: sub.currentPeriodEnd?.toISOString() ?? null,
    purchasedPacks: sub.purchasedPacks,
    limits,
    usage: {
      messages: messageCount,
      webhooks: webhookCount,
      channels: channelCount,
    },
    hasSubscription: !!sub.paddleSubscriptionId,
  };
}

export async function getSubscriptionStatus() {
  const { orgId } = await requireAdminOrOwner();
  const sub = await prisma.subscription.findUnique({
    where: { organizationId: orgId },
    select: {
      plan: true,
      status: true,
      paddleSubscriptionId: true,
      purchasedPacks: true,
    },
  });
  return {
    plan: sub?.plan ?? "free",
    status: sub?.status ?? "active",
    hasSubscription: !!sub?.paddleSubscriptionId,
    totalPacks: sub?.purchasedPacks ?? 0,
  };
}

/**
 * Start an upgrade or resubscribe. Orgs without a live Paddle subscription get
 * checkout data for a new one. Orgs that still have one (active, past_due, or
 * cancelled but running to period end) get it changed in place: a second
 * checkout would create a second subscription and bill the customer twice.
 * The subscription.updated webhook then syncs the new plan.
 */
export async function startPlanChange(
  targetPlan: PlanId,
): Promise<
  ActionResult<
    | {
        kind: "checkout";
        priceId: string;
        customerId: string;
        organizationId: string;
        organizationSignature: string;
      }
    | { kind: "changed" }
  >
> {
  return runAction(async () => {
    const { session, orgId } = await requireAdminOrOwner();
    const plan = checkoutPlanSchema.parse(targetPlan);

    const priceId = getPaddlePriceId(plan);
    if (!priceId) throw new UserError("Invalid plan");

    const sub = await getOrCreateSubscription(orgId);
    const recordPlanChange = () =>
      recordAudit({
        orgId,
        actor: { type: "user", userId: session.user.id },
        action: "billing.plan_change.start",
        target: { type: "subscription", id: orgId },
        metadata: { plan },
      });

    if (sub.paddleSubscriptionId) {
      const paddle = getPaddle();
      if (!paddle) throw new UserError("Billing not configured");
      // Ask Paddle, not our row: the webhook that ended or changed it may lag.
      const live = await paddle.subscriptions.get(sub.paddleSubscriptionId);
      if (live.status !== "canceled") {
        if (live.status === "paused") {
          throw new UserError("Your subscription is paused. Resume it via Manage billing first.");
        }
        if (live.status === "past_due") {
          throw new UserError("Your last payment failed. Update your payment method in the customer portal first.");
        }
        // Paddle rejects item changes while a change (e.g. cancel) is scheduled.
        if (live.scheduledChange) {
          await paddle.subscriptions.update(live.id, { scheduledChange: null });
        }
        const hasPlan = live.items.some((item) => item.price?.id === priceId);
        if (!hasPlan) {
          await paddle.subscriptions.update(live.id, {
            items: [{ priceId, quantity: 1 }],
            prorationBillingMode: "prorated_immediately",
          });
        }
        if (live.scheduledChange || !hasPlan) await recordPlanChange();
        return { kind: "changed" as const };
      }
      // The event that says so may arrive after those of the new subscription, which are ignored
      // while this one counts as running.
      await prisma.subscription.updateMany({
        where: { organizationId: orgId, paddleSubscriptionId: live.id },
        data: { status: "cancelled", currentPeriodEnd: new Date() },
      });
    }

    const customerId = await paddleCustomerIdOf(session.user);
    await recordPlanChange();
    return {
      kind: "checkout" as const,
      priceId,
      customerId,
      organizationId: orgId,
      organizationSignature: signCheckout(orgId, customerId),
    };
  });
}

// Pack credit happens on checkout.completed via the transaction.completed webhook.
export async function getMessagePackCheckoutData(): Promise<
  ActionResult<{
    priceId: string;
    customerId: string;
    organizationId: string;
    organizationSignature: string;
  }>
> {
  return runAction(async () => {
    const { session, orgId } = await requireAdminOrOwner();

    const sub = await getOrCreateSubscription(orgId);
    // A paused or ended subscription is on the free plan, where a pack adds nothing.
    if (!sub.paddleSubscriptionId || effectivePlan(sub) === "free") {
      throw new UserError("No active subscription - upgrade first");
    }

    const priceId = getMessagePackPriceId();
    if (!priceId) {
      throw new UserError("Message pack price not configured");
    }

    const customerId = sub.paddleCustomerId ?? (await paddleCustomerIdOf(session.user));
    return {
      priceId,
      customerId,
      organizationId: orgId,
      organizationSignature: signCheckout(orgId, customerId),
    };
  });
}

export async function getCustomerPortalUrl(): Promise<ActionResult<string>> {
  return runAction(async () => {
    const { session, orgId } = await requireAdminOrOwner();

    const paddle = getPaddle();
    if (!paddle) throw new UserError("Billing not configured");

    const sub = await prisma.subscription.findUnique({
      where: { organizationId: orgId },
      select: { paddleCustomerId: true, paddleSubscriptionId: true },
    });

    if (!sub?.paddleCustomerId) {
      throw new UserError("No billing customer yet - upgrade first");
    }

    // The portal shows everything the customer pays for. An admin of this project only may not
    // see (or cancel) the customer's other projects, so then only the customer gets in.
    const otherProjects = await prisma.subscription.count({
      where: { paddleCustomerId: sub.paddleCustomerId, organizationId: { not: orgId } },
    });
    if (otherProjects > 0) {
      const customer = await paddle.customers.get(sub.paddleCustomerId);
      if (!session.user.emailVerified || customer.email.toLowerCase() !== session.user.email.toLowerCase()) {
        throw new UserError(
          "This project is paid by someone who also pays for other projects. Only they can open the customer portal.",
        );
      }
    }

    const portalSession = await paddle.customerPortalSessions.create(
      sub.paddleCustomerId,
      sub.paddleSubscriptionId ? [sub.paddleSubscriptionId] : [],
    );

    return portalSession.urls.general.overview;
  });
}

export async function cancelSubscription(): Promise<ActionResult> {
  return runAction(async () => {
    const { session, orgId } = await requireAdminOrOwner();

    const paddle = getPaddle();
    if (!paddle) throw new UserError("Billing not configured");

    const sub = await prisma.subscription.findUnique({
      where: { organizationId: orgId },
      select: { paddleSubscriptionId: true },
    });

    if (!sub?.paddleSubscriptionId) {
      throw new UserError("No active subscription");
    }

    await paddle.subscriptions.cancel(sub.paddleSubscriptionId, {
      effectiveFrom: "next_billing_period",
    });

    await recordAudit({
      orgId,
      actor: { type: "user", userId: session.user.id },
      action: "billing.cancel",
      target: { type: "subscription", id: orgId },
    });
  });
}
