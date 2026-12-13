import { ZodError } from "zod";
import { prisma } from "@/lib/db";
import { getQueue, DELIVERY_QUEUE } from "@/lib/queue";
import { enforceRateLimit, RateLimitError } from "@/lib/rate-limit";
import { getChannel } from "@/channels";
import { errorLogFields, isExternalDeliveryError, isPermanentChannelError, PermanentChannelError } from "@/channels/errors";
import { notifyFailure } from "./failure-notifier";
import type { Notification } from "@/channels/types";
import { logger as rootLogger } from "@/lib/logger";
import { decryptJson } from "@/lib/crypto/secrets";

export const MAX_RETRIES = 5;

// Conservative per-channel-type send caps (deliveries per window), keyed by
// channel registry type. Channels not listed are unthrottled. Enforced via the
// shared Postgres RateLimit table (per channelId) so the cap holds across
// worker instances. A throttled delivery is rescheduled without consuming a
// retry, it does not fail. Fixed window with global defaults; make it
// per-channel configurable if users need to tune it.
export const CHANNEL_RATE_LIMITS: Record<string, { limit: number; windowMs: number }> = {
  slack: { limit: 60, windowMs: 60_000 }, // Slack incoming webhooks ~1 msg/s
  telegram: { limit: 20, windowMs: 60_000 }, // Telegram ~20 msg/min per group
  discord: { limit: 50, windowMs: 60_000 }, // Discord webhooks ~5/s, kept conservative
  // Google Chat: 1 msg/s per space, a burst within the second gets 429.
  // ponytail: keyed per channel, two channels posting to the same space can still exceed it.
  "google-chat": { limit: 1, windowMs: 1_000 },
};

export { MAX_DELIVERY_AGE_MS, isWithinRetryWindow } from "./retry-window";
import { MAX_DELIVERY_AGE_MS } from "./retry-window";

/** The sanitized error thrown to pg-boss for a retry: handleDelivery has already logged it. */
export class DeliveryRetryError extends Error {}

export interface DeliveryJobData {
  deliveryId: string;
  trace?: string[];
}

export async function handleDelivery(data: DeliveryJobData): Promise<void> {
  const logger = rootLogger.child({
    component: "worker",
    deliveryId: data.deliveryId,
  });

  // Idempotency: only claim rows still eligible to send. PENDING/FAILED are
  // the normal lifecycle states; STALE means the sweep marked the row as not
  // picked up in time - its job can still arrive late (worker downtime,
  // backlog), so it stays claimable within the 24h retry window. Nothing
  // older than 24h is ever sent: expired rows stay STALE/FAILED. A DELIVERED
  // row means the channel already accepted this notification (pg-boss can
  // redeliver after a crash between send success and job ack); a PROCESSING
  // row means another worker is already handling it. Either way, do not
  // re-send. Claiming before loading the full delivery (incl. the message's
  // jsonb payload) avoids that load on the common already-delivered-
  // redelivery path.
  const claim = await prisma.delivery.updateMany({
    where: {
      id: data.deliveryId,
      status: { in: ["PENDING", "FAILED", "STALE"] },
      createdAt: { gte: new Date(Date.now() - MAX_DELIVERY_AGE_MS) },
    },
    data: {
      status: "PROCESSING",
      attempts: { increment: 1 },
    },
  });

  if (claim.count === 0) {
    const existing = await prisma.delivery.findUnique({
      where: { id: data.deliveryId },
      select: { status: true },
    });
    // Deleted with its project or account: nothing to send, and a retry would not change that.
    if (!existing) {
      logger.info("Delivery not found - deleted, job dropped");
      return;
    }
    logger.info(
      { status: existing.status },
      "Skipping delivery - not in a claimable state",
    );
    return;
  }

  const delivery = await prisma.delivery.findUnique({
    where: { id: data.deliveryId },
    include: {
      channel: true,
      message: { include: { webhook: { select: { name: true } } } },
    },
  });

  if (!delivery) {
    logger.info("Delivery deleted after claim - job dropped");
    return;
  }

  const jobLogger = logger.child({
    channelId: delivery.channelId,
    channelType: delivery.channel.type,
    messageId: delivery.messageId,
    attempt: delivery.attempts + 1,
  });

  jobLogger.debug({ channelName: delivery.channel.name }, "Delivery processing");

  // Retries can arrive up to 24h later; a channel disabled or deleted since
  // then must stop receiving. Terminal, but not a failure worth alerting on.
  if (!delivery.channel.enabled || delivery.channel.deletedAt) {
    await prisma.delivery.update({
      where: { id: delivery.id },
      data: { status: "FAILED", attempts: MAX_RETRIES, lastError: "Channel disabled" },
    });
    jobLogger.info("Channel disabled, delivery dropped");
    return;
  }

  // Per-channel throttle. Checked after the claim so the channel type is known
  // without an extra hot-path query; when over the cap we release the claim
  // (back to PENDING, undo the attempt increment) and reschedule with a delay,
  // so throttling never counts as a failed retry. enforceRateLimit only
  // increments its counter on the allowed branch, so throttled ticks are free.
  const rateLimit = CHANNEL_RATE_LIMITS[delivery.channel.type];
  if (rateLimit) {
    try {
      await enforceRateLimit(`channel-send:${delivery.channelId}`, rateLimit.limit, rateLimit.windowMs);
    } catch (err) {
      if (err instanceof RateLimitError) {
        await prisma.delivery.update({
          where: { id: delivery.id },
          data: { status: "PENDING", attempts: { decrement: 1 } },
        });
        const delaySec = Math.max(1, Math.ceil(err.retryAfterMs / 1000));
        const queue = await getQueue();
        await queue.insert(DELIVERY_QUEUE, [
          {
            data: { deliveryId: delivery.id, trace: data.trace },
            startAfter: delaySec,
          },
        ]);
        jobLogger.info({ delaySec }, "Delivery throttled - rescheduled");
        return;
      }
      throw err;
    }
  }

  const handler = getChannel(delivery.channel.type);
  if (!handler) {
    jobLogger.error({ channelType: delivery.channel.type }, "Unknown channel type");
    const updated = await prisma.delivery.update({
      where: { id: delivery.id },
      data: {
        status: "FAILED",
        attempts: MAX_RETRIES, // terminal: keeps the sweep from re-enqueueing
        lastError: `Unknown channel type: ${delivery.channel.type}`,
      },
    });
    await notifyFailure({ ...delivery, ...updated });
    return;
  }

  const notification: Notification = {
    title: delivery.message.title,
    message: delivery.message.message,
    priority: delivery.message.priority ?? undefined,
    tags: delivery.message.tags.length > 0 ? delivery.message.tags : undefined,
    payload: (delivery.message.payload as Record<string, unknown>) || undefined,
    // Only written by the receiver from pickForwardHeaders (string values).
    headers: (delivery.message.headers as Record<string, string> | null) ?? undefined,
  };

  try {
    // A ZodError here means the stored config drifted from the schema (hand
    // edit, migration). Invalid config is permanent per the channel contract,
    // so surface it as PermanentChannelError to short-circuit retries.
    let config: unknown;
    try {
      config = handler.configSchema.parse(decryptJson(delivery.channel.config));
    } catch (parseErr) {
      if (parseErr instanceof ZodError) {
        throw new PermanentChannelError(`Invalid channel config: ${parseErr.message}`);
      }
      throw parseErr;
    }
    // Exhaust `attempts` before the request goes out: whatever happens from here on (a crash,
    // a failed status write), neither pg-boss nor the sweep sends this delivery again.
    if (handler.atMostOnce) {
      await prisma.delivery.update({ where: { id: delivery.id }, data: { attempts: MAX_RETRIES } });
    }
    await handler.send(config, notification, {
      channelId: delivery.channelId,
      channelPublicId: delivery.channel.publicId,
      deliveryId: delivery.id,
      trace: data.trace,
    });

    await prisma.delivery.update({
      where: { id: delivery.id },
      data: {
        status: "DELIVERED",
        deliveredAt: new Date(),
      },
    });

    jobLogger.debug({ channelName: delivery.channel.name }, "Delivery succeeded");
  } catch (err) {
    const errorMessage =
      err instanceof Error ? err.message : "Unknown error";

    const permanent = isPermanentChannelError(err);

    // A permanent failure is terminal. Exhaust `attempts` so the sweep's
    // "FAILED with retries left" recovery never re-enqueues it (which would
    // retry a 4xx/config error five times and alert on each).
    const updated = await prisma.delivery.update({
      where: { id: delivery.id },
      data: {
        status: "FAILED",
        lastError: errorMessage,
        ...(permanent ? { attempts: MAX_RETRIES } : {}),
      },
    });

    // Target-side failures log at info (no Sentry event); anything else is
    // likely a bug in our channel code and stays loud.
    const external = isExternalDeliveryError(err);

    if (permanent) {
      jobLogger[external ? "info" : "error"]({ ...errorLogFields(err), ...(!external && { err }), attempts: updated.attempts }, "Delivery permanently failed (non-retryable)");
      await notifyFailure({ ...delivery, ...updated });
      return;
    }

    if (updated.attempts >= MAX_RETRIES) {
      jobLogger[external ? "info" : "error"]({ ...errorLogFields(err), ...(!external && { err }), attempts: updated.attempts, maxRetries: MAX_RETRIES }, "Delivery permanently failed");
      await notifyFailure({ ...delivery, ...updated });
    } else {
      jobLogger[external ? "info" : "warn"]({ ...errorLogFields(err), ...(!external && { err }), attempts: updated.attempts }, "Delivery failed, will retry");
      // pg-boss records the thrown error on its OTel span: the provider's response stays in
      // Delivery.lastError, the span only gets the error name.
      throw new DeliveryRetryError(`Delivery failed: ${errorLogFields(err).errorName}`);
    }
  }
}
