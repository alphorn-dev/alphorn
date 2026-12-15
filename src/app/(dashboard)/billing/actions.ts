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
} from "@/lib/billing/subscription";
import {
  getPaddlePriceId,
  getMessagePackPriceId,
  type PlanId,
} from "@/lib/billing/plans";
import { signOrganizationId } from "@/lib/billing/checkout-signature";
import { recordAudit } from "@/lib/audit";
import { runAction, UserError, type ActionResult } from "@/lib/action-result";

// Plans sold through Paddle checkout.
const checkoutPlanSchema = z.enum(["pro", "business"], { error: "Invalid plan" });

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
        customerId: string | null;
        email: string;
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
    }

    await recordPlanChange();
    return {
      kind: "checkout" as const,
      priceId,
      customerId: sub.paddleCustomerId,
      email: session.user.email,
      organizationId: orgId,
      organizationSignature: signOrganizationId(orgId),
    };
  });
}

// Pack credit happens on checkout.completed via the transaction.completed webhook.
export async function getMessagePackCheckoutData(): Promise<
  ActionResult<{
    priceId: string;
    customerId: string | null;
    email: string;
    organizationId: string;
    organizationSignature: string;
  }>
> {
  return runAction(async () => {
    const { session, orgId } = await requireAdminOrOwner();

    const sub = await prisma.subscription.findUnique({
      where: { organizationId: orgId },
      select: { paddleCustomerId: true, paddleSubscriptionId: true },
    });

    if (!sub?.paddleSubscriptionId) {
      throw new UserError("No active subscription - upgrade first");
    }

    const priceId = getMessagePackPriceId();
    if (!priceId) {
      throw new UserError("Message pack price not configured");
    }

    return {
      priceId,
      customerId: sub.paddleCustomerId,
      email: session.user.email,
      organizationId: orgId,
      organizationSignature: signOrganizationId(orgId),
    };
  });
}

export async function getCustomerPortalUrl(): Promise<ActionResult<string>> {
  return runAction(async () => {
    const { orgId } = await requireAdminOrOwner();

    const paddle = getPaddle();
    if (!paddle) throw new UserError("Billing not configured");

    const sub = await prisma.subscription.findUnique({
      where: { organizationId: orgId },
      select: { paddleCustomerId: true, paddleSubscriptionId: true },
    });

    if (!sub?.paddleCustomerId) {
      throw new UserError("No billing customer yet - upgrade first");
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
