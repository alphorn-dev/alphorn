import { NextResponse } from "next/server";
import {
  EventName,
  type EventEntity,
  type SubscriptionNotification,
  type TransactionNotification,
} from "@paddle/paddle-node-sdk";
import { Prisma } from "@/generated/prisma/client";
import { getPaddle } from "@/lib/billing/paddle";
import { claimPaddleEvent } from "@/lib/billing/paddle-events";
import { paddleEnv } from "@/lib/billing/env";
import { getPlanFromPriceId, getMessagePackPriceId } from "@/lib/billing/plans";
import { enforcePlanLimits } from "@/lib/billing/enforce-limits";
import { effectivePlan } from "@/lib/billing/subscription";
import { recordSubscriptionTransition } from "@/lib/billing/subscription-events";
import { verifyOrganizationSignature } from "@/lib/billing/checkout-signature";
import { prisma } from "@/lib/db";
import {
  PayloadTooLargeError,
  readBodyWithLimit,
} from "@/lib/http/body-limit";
import { logger } from "@/lib/logger";
import { requestInfo } from "@pulseward/security/next";
import { security } from "@/lib/security";
import { recordAudit } from "@/lib/audit";
import type { AuditAction } from "@/lib/audit-catalog";

const log = logger.child({ module: "paddle-webhook" });
const PADDLE_WEBHOOK_BODY_LIMIT_BYTES = 256 * 1024;

type Tx = Prisma.TransactionClient;

export async function POST(request: Request) {
  const paddle = getPaddle();
  if (!paddle) {
    return NextResponse.json(
      { error: "Billing not configured" },
      { status: 503 },
    );
  }

  const webhookSecret = paddleEnv().PADDLE_WEBHOOK_SECRET;
  if (!webhookSecret) {
    log.error("PADDLE_WEBHOOK_SECRET is not set");
    return NextResponse.json(
      { error: "Webhook secret not configured" },
      { status: 500 },
    );
  }

  const signature = request.headers.get("paddle-signature");
  if (!signature) {
    log.info("Missing paddle-signature header");
    void security.webhookSignatureInvalid({ ...requestInfo(request, security.clientIp, security.country), source: "paddle", reason: "missing" });
    return NextResponse.json({ error: "Missing signature" }, { status: 400 });
  }

  let rawBody: string;
  try {
    rawBody = await readBodyWithLimit(request, PADDLE_WEBHOOK_BODY_LIMIT_BYTES);
  } catch (err) {
    if (err instanceof PayloadTooLargeError) {
      log.info(
        { limit: err.limit },
        "Paddle webhook payload too large",
      );
      return NextResponse.json(
        { error: "Payload too large", limit: err.limit },
        { status: 413 },
      );
    }
    return NextResponse.json({ error: "Failed to read body" }, { status: 400 });
  }

  let event: EventEntity;
  try {
    event = await paddle.webhooks.unmarshal(rawBody, webhookSecret, signature);
  } catch (err) {
    log.info({ err }, "Webhook signature verification failed");
    void security.webhookSignatureInvalid({ ...requestInfo(request, security.clientIp, security.country), source: "paddle", reason: "invalid" });
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }

  // Idempotency + handler in one transaction. Inserting PaddleEvent at the
  // start atomically claims the event ID; if the handler throws, the whole
  // transaction rolls back and Paddle's retry will reprocess cleanly.
  let packChange: PackChange | undefined;
  try {
    await prisma.$transaction(
      async (tx) => {
        if (!(await claimPaddleEvent(tx, event.eventId, event.eventType))) {
          throw new DuplicateEventError();
        }

        packChange = await dispatch(tx, event);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
    );
  } catch (err) {
    if (err instanceof DuplicateEventError) {
      log.info(
        { eventId: event.eventId, eventType: event.eventType },
        "Duplicate event, skipping",
      );
      return NextResponse.json({ ok: true });
    }
    if (err instanceof RejectedEventError) {
      log.warn(
        { eventId: event.eventId, eventType: event.eventType, reason: err.message },
        "Rejecting event, not retrying",
      );
      await prisma.paddleEvent
        .upsert({
          where: { id: event.eventId },
          create: {
            id: event.eventId,
            type: event.eventType,
            error: err.message,
          },
          update: { error: err.message },
        })
        .catch(() => {});
      return NextResponse.json({ ok: true });
    }
    if (err instanceof RetryableError) {
      log.warn(
        { eventId: event.eventId, eventType: event.eventType, reason: err.message },
        "Retryable error, asking Paddle to retry",
      );
      // Record the failure on a separate connection so we keep a debug trail
      // even though the transaction rolled back.
      await prisma.paddleEvent
        .upsert({
          where: { id: event.eventId },
          create: {
            id: event.eventId,
            type: event.eventType,
            error: err.message,
          },
          update: { error: err.message },
        })
        .catch(() => {});
      return NextResponse.json({ error: err.message }, { status: 503 });
    }

    log.error(
      { err, eventId: event.eventId, eventType: event.eventType },
      "Error processing webhook event",
    );
    await prisma.paddleEvent
      .upsert({
        where: { id: event.eventId },
        create: {
          id: event.eventId,
          type: event.eventType,
          error: err instanceof Error ? err.message : "Unknown",
        },
        update: { error: err instanceof Error ? err.message : "Unknown" },
      })
      .catch(() => {});
    return NextResponse.json({ error: "Internal error" }, { status: 500 });
  }

  // After the commit, never inside the transaction: recordAudit uses its own connection and
  // must not roll the event back. One row per SubscriptionEvent this event produced.
  // The event is already applied: a failed read here must not answer 500.
  try {
    const transitions = await prisma.subscriptionEvent.findMany({
      where: { paddleEventId: event.eventId },
    });
    for (const t of transitions) {
      await recordAudit({
        orgId: t.organizationId,
        actor: { type: "system", label: "Paddle" },
        action: `subscription.${t.type}` as AuditAction,
        target: { type: "subscription", id: t.organizationId },
        metadata: {
          fromPlan: t.fromPlan,
          toPlan: t.toPlan,
          fromStatus: t.fromStatus,
          toStatus: t.toStatus,
        },
        context: {},
      });
    }
    if (packChange) {
      await recordAudit({
        orgId: packChange.orgId,
        actor: { type: "system", label: "Paddle" },
        action: `billing.message_pack.${packChange.type}`,
        target: { type: "subscription", id: packChange.orgId },
        metadata: { packs: packChange.packs },
        context: {},
      });
    }
  } catch (err) {
    log.error({ err, eventId: event.eventId }, "Audit log for paddle event failed");
  }

  log.info(
    { eventId: event.eventId, eventType: event.eventType },
    "Processed paddle webhook event",
  );
  return NextResponse.json({ ok: true });
}

class DuplicateEventError extends Error {}
class RetryableError extends Error {}
class RejectedEventError extends Error {}

/** A change of purchased message packs: no SubscriptionEvent records it, so it is audited on its own. */
type PackChange = { orgId: string; type: "purchase" | "reset"; packs: number };

async function dispatch(tx: Tx, event: EventEntity): Promise<PackChange | undefined> {
  switch (event.eventType) {
    case EventName.SubscriptionCreated:
    case EventName.SubscriptionUpdated:
    case EventName.SubscriptionActivated:
    case EventName.SubscriptionResumed:
      return handleSubscriptionUpdate(
        tx,
        event.data as SubscriptionNotification,
        event.eventId,
      );

    case EventName.SubscriptionCanceled:
      await handleSubscriptionStatus(
        tx,
        event.data as SubscriptionNotification,
        "cancelled",
        event.eventId,
      );
      break;

    case EventName.SubscriptionPaused:
      await handleSubscriptionStatus(
        tx,
        event.data as SubscriptionNotification,
        "paused",
        event.eventId,
      );
      break;

    case EventName.SubscriptionPastDue:
      await handleSubscriptionStatus(
        tx,
        event.data as SubscriptionNotification,
        "past_due",
        event.eventId,
      );
      break;

    case EventName.TransactionCompleted:
      return handleTransactionCompleted(
        tx,
        event.data as TransactionNotification,
        event.eventId,
      );

    default:
      log.info(
        { eventType: event.eventType },
        "Unhandled event type, ignoring",
      );
  }
}

/**
 * The org claimed in checkout customData, if it can be trusted. The browser
 * sets customData, so a claim counts only when it carries our signature
 * (handed to an admin of that org by the billing actions) or when that org is
 * already bound to this event's Paddle customer (subscriptions from before
 * signing existed). `refused` is the claimed org id when a claim was ignored.
 */
async function trustedCustomDataOrg(
  tx: Tx,
  customData: unknown,
  customerId: string | null,
): Promise<{ orgId: string | null; refused: string | null }> {
  const fields = customData as Record<string, unknown> | null;
  const claimed = fields?.organizationId;
  if (typeof claimed !== "string") return { orgId: null, refused: null };
  if (verifyOrganizationSignature(claimed, fields?.organizationSignature)) {
    return { orgId: claimed, refused: null };
  }
  if (customerId) {
    const bound = await tx.subscription.findUnique({
      where: { organizationId: claimed },
      select: { paddleCustomerId: true },
    });
    if (bound?.paddleCustomerId === customerId) return { orgId: claimed, refused: null };
  }
  return { orgId: null, refused: claimed };
}

// Someone paid but the event names an org we cannot verify: refuse it, and
// log at error so the operator sees a customer who was not provisioned.
function refuseUnverifiedClaim(
  claimedOrganizationId: string,
  customerId: string | null,
  eventId: string,
): never {
  log.error(
    { claimedOrganizationId, customerId, eventId },
    "Paddle event not provisioned: customData.organizationId is not verified",
  );
  throw new RejectedEventError(
    `unverified customData.organizationId=${claimedOrganizationId}`,
  );
}

/**
 * Resolve the org for a subscription event. Falls back from trusted
 * customData → paddleSubscriptionId → paddleCustomerId. Returns null when
 * nothing links it yet; the caller asks Paddle to retry.
 */
async function resolveOrgIdForSubscription(
  tx: Tx,
  data: SubscriptionNotification,
  eventId: string,
): Promise<string | null> {
  const { orgId: fromCustomData, refused } = await trustedCustomDataOrg(
    tx,
    data.customData,
    data.customerId,
  );
  if (fromCustomData) {
    // Keep the binding consistent even for a trusted claim: reject
    // permanently if the event's paddleCustomerId is already bound to a
    // different org, or the claimed org is already bound to a different
    // paddleCustomerId.
    const byCustomer = await tx.subscription.findUnique({
      where: { paddleCustomerId: data.customerId },
      select: { organizationId: true },
    });
    if (byCustomer && byCustomer.organizationId !== fromCustomData) {
      throw new RejectedEventError(
        `customData.organizationId=${fromCustomData} does not match org ${byCustomer.organizationId} already linked to paddleCustomerId=${data.customerId}`,
      );
    }
    const claimedOrg = await tx.subscription.findUnique({
      where: { organizationId: fromCustomData },
      select: { paddleCustomerId: true },
    });
    if (
      claimedOrg?.paddleCustomerId &&
      claimedOrg.paddleCustomerId !== data.customerId
    ) {
      throw new RejectedEventError(
        `org ${fromCustomData} is linked to paddleCustomerId=${claimedOrg.paddleCustomerId}, event carried ${data.customerId}`,
      );
    }
    return fromCustomData;
  }

  const bySubId = await tx.subscription.findUnique({
    where: { paddleSubscriptionId: data.id },
    select: { organizationId: true },
  });
  if (bySubId) return bySubId.organizationId;

  const byCustomerId = await tx.subscription.findUnique({
    where: { paddleCustomerId: data.customerId },
    select: { organizationId: true },
  });
  if (byCustomerId) return byCustomerId.organizationId;

  if (refused) refuseUnverifiedClaim(refused, data.customerId, eventId);
  return null;
}

/**
 * True when the org is already bound to a different Paddle subscription that
 * still runs (active, or cancelled but not yet past its period end). Events
 * from a second subscription (double checkout, stale tab) must not overwrite
 * the live one, or the org flips between plans as each one renews.
 */
function belongsToOtherLiveSubscription(
  existing: {
    paddleSubscriptionId: string | null;
    status: string;
    currentPeriodEnd: Date | null;
  } | null,
  subscriptionId: string,
): boolean {
  if (!existing?.paddleSubscriptionId || existing.paddleSubscriptionId === subscriptionId) {
    return false;
  }
  const ended =
    existing.status === "cancelled" &&
    (!existing.currentPeriodEnd || existing.currentPeriodEnd.getTime() <= Date.now());
  return !ended;
}

async function handleSubscriptionUpdate(
  tx: Tx,
  data: SubscriptionNotification,
  paddleEventId: string,
): Promise<PackChange | undefined> {
  const organizationId = await resolveOrgIdForSubscription(tx, data, paddleEventId);
  if (!organizationId) {
    // The checkout's customData is the only authoritative source for the
    // very first event on a new subscription. If it's missing AND we have no
    // existing record, ask Paddle to retry - by then the checkout flow will
    // have stored the link.
    throw new RetryableError(
      `Cannot resolve organizationId for subscription ${data.id}`,
    );
  }

  // Scan every item: the plan price is not necessarily first. Mapping an
  // unknown price to "free" would make enforcePlanLimits disable the paying
  // customer's webhooks, so refuse the event instead (it stays replayable
  // from the Paddle dashboard once the price env is fixed).
  const plan = data.items
    .map((item) => (item.price?.id ? getPlanFromPriceId(item.price.id) : null))
    .find((p) => p !== null);
  if (!plan) {
    throw new RejectedEventError(
      `subscription ${data.id} has no item with a known plan price`,
    );
  }
  const periodStart = data.currentBillingPeriod?.startsAt
    ? new Date(data.currentBillingPeriod.startsAt)
    : null;
  const periodEnd = data.currentBillingPeriod?.endsAt
    ? new Date(data.currentBillingPeriod.endsAt)
    : null;
  const paddleUpdatedAt = data.updatedAt ? new Date(data.updatedAt) : null;

  // Trust Paddle's status verbatim (we spell "cancelled" with two L's
  // internally; everything else matches). A pending cancellation at period
  // end shows up as `scheduledChange.action === "cancel"` while status
  // stays "active" - reflect that as "cancelled" so the UI shows it.
  const rawStatus = data.status as string;
  const scheduledCancel =
    (data as unknown as { scheduledChange?: { action?: string } | null })
      .scheduledChange?.action === "cancel";
  const status =
    rawStatus === "canceled" || scheduledCancel
      ? "cancelled"
      : rawStatus;

  const existing = await tx.subscription.findUnique({
    where: { organizationId },
    select: {
      currentPeriodStart: true,
      currentPeriodEnd: true,
      paddleSubscriptionId: true,
      paddleUpdatedAt: true,
      plan: true,
      status: true,
      manualPlanExpiresAt: true,
      purchasedPacks: true,
    },
  });

  if (belongsToOtherLiveSubscription(existing, data.id)) {
    // warn: reaches Sentry, the customer may be paying twice and need a refund.
    log.warn(
      { organizationId, subscriptionId: data.id, liveSubscriptionId: existing?.paddleSubscriptionId },
      "Ignoring event from a second Paddle subscription",
    );
    return;
  }

  // Enterprise plans are manual-only and never bound to a Paddle subscription.
  // If a webhook somehow resolves to an enterprise org (e.g. a stray checkout
  // with our organizationId in customData), refuse to overwrite it.
  if (existing && effectivePlan(existing) === "enterprise") {
    log.warn(
      { organizationId, subscriptionId: data.id },
      "Refusing to overwrite enterprise plan from Paddle webhook",
    );
    return;
  }

  // Out-of-order guard: drop events older than the latest one we applied.
  if (
    existing?.paddleUpdatedAt &&
    paddleUpdatedAt &&
    existing.paddleUpdatedAt.getTime() > paddleUpdatedAt.getTime()
  ) {
    log.info(
      {
        organizationId,
        subscriptionId: data.id,
        applied: existing.paddleUpdatedAt,
        incoming: paddleUpdatedAt,
      },
      "Dropping out-of-order subscription update",
    );
    return;
  }

  const billingPeriodChanged =
    existing?.currentPeriodStart &&
    periodStart &&
    existing.currentPeriodStart.getTime() !== periodStart.getTime();

  await tx.subscription.upsert({
    where: { organizationId },
    create: {
      organizationId,
      paddleCustomerId: data.customerId,
      paddleSubscriptionId: data.id,
      plan,
      status,
      currentPeriodStart: periodStart,
      currentPeriodEnd: periodEnd,
      paddleUpdatedAt,
      purchasedPacks: 0,
    },
    update: {
      paddleCustomerId: data.customerId,
      paddleSubscriptionId: data.id,
      plan,
      status,
      currentPeriodStart: periodStart,
      currentPeriodEnd: periodEnd,
      paddleUpdatedAt,
      ...(billingPeriodChanged ? { purchasedPacks: 0 } : {}),
    },
  });

  await recordSubscriptionTransition(tx, {
    organizationId,
    fromPlan: existing?.plan ?? null,
    toPlan: plan,
    fromStatus: existing?.status ?? null,
    toStatus: status,
    occurredAt: paddleUpdatedAt ?? new Date(),
    paddleEventId,
  });

  await enforcePlanLimits(tx, organizationId);

  log.info(
    { organizationId, subscriptionId: data.id, plan, billingPeriodChanged },
    "Subscription updated",
  );
  if (billingPeriodChanged && existing.purchasedPacks > 0) {
    return { orgId: organizationId, type: "reset", packs: existing.purchasedPacks };
  }
}

async function handleSubscriptionStatus(
  tx: Tx,
  data: SubscriptionNotification,
  status: "cancelled" | "paused" | "past_due",
  paddleEventId: string,
) {
  const organizationId = await resolveOrgIdForSubscription(tx, data, paddleEventId);
  if (!organizationId) {
    throw new RetryableError(
      `Cannot resolve organizationId for subscription ${data.id} (${status})`,
    );
  }

  const paddleUpdatedAt = data.updatedAt ? new Date(data.updatedAt) : null;
  const existing = await tx.subscription.findUnique({
    where: { organizationId },
    select: {
      paddleUpdatedAt: true,
      plan: true,
      status: true,
      paddleSubscriptionId: true,
      currentPeriodEnd: true,
    },
  });

  if (belongsToOtherLiveSubscription(existing, data.id)) {
    log.warn(
      { organizationId, subscriptionId: data.id, liveSubscriptionId: existing?.paddleSubscriptionId, status },
      "Ignoring status event from a second Paddle subscription",
    );
    return;
  }

  if (
    existing?.paddleUpdatedAt &&
    paddleUpdatedAt &&
    existing.paddleUpdatedAt.getTime() > paddleUpdatedAt.getTime()
  ) {
    log.info(
      { organizationId, subscriptionId: data.id, status },
      "Dropping out-of-order status event",
    );
    return;
  }

  await tx.subscription.upsert({
    where: { organizationId },
    create: {
      organizationId,
      paddleCustomerId: data.customerId,
      paddleSubscriptionId: data.id,
      plan: "free",
      status,
      paddleUpdatedAt,
    },
    update: { status, paddleUpdatedAt },
  });

  // Status-change webhooks never touch the plan - keep from/to identical so
  // the classifier sees a pure status transition.
  const plan = existing?.plan ?? "free";
  await recordSubscriptionTransition(tx, {
    organizationId,
    fromPlan: existing?.plan ?? null,
    toPlan: plan,
    fromStatus: existing?.status ?? null,
    toStatus: status,
    occurredAt: paddleUpdatedAt ?? new Date(),
    paddleEventId,
  });

  // Status changes can drop entitlements (see effectivePlan), so enforce
  // resource limits here too, not only on plan changes.
  await enforcePlanLimits(tx, organizationId);

  log.info({ organizationId, subscriptionId: data.id, status }, "Subscription status updated");
}

async function handleTransactionCompleted(
  tx: Tx,
  data: TransactionNotification,
  paddleEventId: string,
): Promise<PackChange | undefined> {
  const messagePackPriceId = getMessagePackPriceId();
  if (!messagePackPriceId) return;

  const packItems = data.items.filter(
    (item) => item.price?.id === messagePackPriceId,
  );
  if (packItems.length === 0) return;

  const totalPacks = packItems.reduce((sum, item) => sum + item.quantity, 0);
  if (totalPacks <= 0) return;

  const { orgId: fromCustomData, refused } = await trustedCustomDataOrg(
    tx,
    data.customData,
    data.customerId,
  );
  let orgId = fromCustomData;

  if (!orgId && data.subscriptionId) {
    const bySub = await tx.subscription.findUnique({
      where: { paddleSubscriptionId: data.subscriptionId },
      select: { organizationId: true },
    });
    orgId = bySub?.organizationId ?? null;
  }
  if (!orgId && data.customerId) {
    const byCustomer = await tx.subscription.findUnique({
      where: { paddleCustomerId: data.customerId },
      select: { organizationId: true },
    });
    orgId = byCustomer?.organizationId ?? null;
  }

  if (!orgId && refused) refuseUnverifiedClaim(refused, data.customerId, paddleEventId);
  if (!orgId) {
    throw new RetryableError(
      `Cannot resolve organizationId for transaction ${data.id}`,
    );
  }

  await tx.subscription.update({
    where: { organizationId: orgId },
    data: { purchasedPacks: { increment: totalPacks } },
  });

  log.info(
    { organizationId: orgId, packs: totalPacks },
    "Message pack transaction confirmed",
  );
  return { orgId, type: "purchase", packs: totalPacks };
}
