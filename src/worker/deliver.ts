import { ZodError } from "zod";
import { prisma } from "@/lib/db";
import { getQueue, DELIVERY_QUEUE } from "@/lib/queue";
import { reserveSlot } from "@/lib/rate-limit";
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
// worker instances. A throttled delivery reserves the next free slot and is
// rescheduled once, for that slot, without consuming a retry. It only fails if
// no slot is free within its retry window. Global defaults; make it per-channel
// configurable if users need to tune it.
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

// A reserved slot stays valid this long past its time. A job that comes later (worker downtime,
// backlog) reserves a new one, so overdue jobs do not all go out at once.
export const SLOT_GRACE_MS = 60_000;

// Shortest wait after a 429, doubled with every further 429 of the same delivery up to the maximum.
// A longer Retry-After wins.
const RATE_LIMITED_DELAY_MS = 1_000;
const RATE_LIMITED_DELAY_NO_HEADER_MS = 30_000;
const RATE_LIMITED_MAX_DELAY_MS = 15 * 60_000;

/** How long to wait after a 429, given how many came before it. */
export function rateLimitedDelayMs(rateLimited: number, retryAfterMs: number | undefined): number {
  const minDelay = retryAfterMs === undefined ? RATE_LIMITED_DELAY_NO_HEADER_MS : RATE_LIMITED_DELAY_MS;
  return Math.max(retryAfterMs ?? 0, Math.min(minDelay * 2 ** rateLimited, RATE_LIMITED_MAX_DELAY_MS));
}

/** lastError of a delivery dropped because its channel was switched off: not worth an alert. */
export const CHANNEL_DISABLED_ERROR = "Channel disabled";

/** The sanitized error thrown to pg-boss for a retry: handleDelivery has already logged it. */
export class DeliveryRetryError extends Error {}

export interface DeliveryJobData {
  deliveryId: string;
  trace?: string[];
  /** New for every manual resend, the same for its retries. */
  idempotencyKey?: string;
  /** Send slot already reserved for this job, in ms. */
  slot?: number;
  /** How often the target answered 429 so far. */
  rateLimited?: number;
}

/**
 * Release the claim without using up the attempt and queue a new job for `at`. updatedAt is set to
 * that time: the sweep counts from there, so it leaves the row alone while the job waits.
 */
async function reschedule(
  delivery: { id: string; channelId: string },
  job: DeliveryJobData,
  at: number,
  lastError?: string,
): Promise<void> {
  const startAfter = new Date(at);
  await prisma.delivery.update({
    where: { id: delivery.id },
    data: {
      status: "PENDING",
      attempts: { decrement: 1 },
      updatedAt: startAfter,
      ...(lastError !== undefined && { lastError }),
    },
  });
  const queue = await getQueue();
  await queue.insert(DELIVERY_QUEUE, [{ data: job, startAfter, group: { id: delivery.channelId } }]);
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
    attempt: delivery.attempts, // the claim above already counted this one
  });

  jobLogger.debug({ channelName: delivery.channel.name }, "Delivery processing");

  // Retries can arrive up to 24h later; a channel disabled or deleted since
  // then must stop receiving. Terminal, but not a failure worth alerting on.
  if (!delivery.channel.enabled || delivery.channel.deletedAt) {
    await prisma.delivery.update({
      where: { id: delivery.id },
      data: { status: "FAILED", attempts: MAX_RETRIES, lastError: CHANNEL_DISABLED_ERROR },
    });
    jobLogger.info("Channel disabled, delivery dropped");
    return;
  }

  // Terminal: exhausted attempts keep the sweep from re-enqueueing the row.
  const fail = async (lastError: string) => {
    const updated = await prisma.delivery.update({
      where: { id: delivery.id },
      data: { status: "FAILED", attempts: MAX_RETRIES, lastError },
    });
    await notifyFailure(delivery.channelId, updated.updatedAt);
  };

  const deadline = delivery.createdAt.getTime() + MAX_DELIVERY_AGE_MS;

  // Per-channel throttle. Checked after the claim so the channel type is known
  // without an extra hot-path query. A job that comes back for its reserved
  // slot sends without reserving again.
  const rateLimit = CHANNEL_RATE_LIMITS[delivery.channel.type];
  const hasSlot = data.slot !== undefined && Date.now() - data.slot < SLOT_GRACE_MS;
  if (rateLimit && !hasSlot) {
    const slot = await reserveSlot(
      `channel-slot:${delivery.channelId}`,
      rateLimit.limit,
      rateLimit.windowMs,
      deadline,
    );
    if (slot === null) {
      jobLogger.info("Delivery dropped - no send slot within the retry window");
      await fail("Not sent: too many deliveries are waiting for this channel's rate limit, none could be sent within 24 hours");
      return;
    }
    if (slot > Date.now()) {
      await reschedule(delivery, { ...data, slot }, slot);
      jobLogger.info({ delayMs: slot - Date.now() }, "Delivery throttled - rescheduled");
      return;
    }
  }

  const handler = getChannel(delivery.channel.type);
  if (!handler) {
    jobLogger.error({ channelType: delivery.channel.type }, "Unknown channel type");
    await fail(`Unknown channel type: ${delivery.channel.type}`);
    return;
  }

  const message = await prisma.message.findUnique({
    where: { id: delivery.messageId },
    select: { title: true, message: true, priority: true, tags: true, payload: true, headers: true },
  });
  if (!message) {
    logger.info("Delivery deleted after claim - job dropped");
    return;
  }

  const notification: Notification = {
    title: message.title,
    message: message.message,
    priority: message.priority ?? undefined,
    tags: message.tags.length > 0 ? message.tags : undefined,
    payload: (message.payload as Record<string, unknown>) || undefined,
    // Only written by the receiver from pickForwardHeaders (string values).
    headers: (message.headers as Record<string, string> | null) ?? undefined,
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
      idempotencyKey: data.idempotencyKey,
    });

    await prisma.delivery.update({
      where: { id: delivery.id },
      data: {
        status: "DELIVERED",
        deliveredAt: new Date(),
        lastError: null, // from an earlier attempt or the sweep
      },
    });

    jobLogger.debug({ channelName: delivery.channel.name }, "Delivery succeeded");
  } catch (err) {
    // Postgres rejects NUL in text, and a target can answer with anything.
    let errorMessage =
      err instanceof Error ? err.message.replaceAll("\0", "") : "Unknown error";

    let permanent = isPermanentChannelError(err);

    // A 429 is a "later", not a failed attempt: wait as long as the target asks and keep the
    // attempt. Not for at-most-once channels: their attempts are exhausted before the send so that
    // nothing can send twice, and giving them back would open that hole again.
    const { status, retryAfterMs } = (err ?? {}) as { status?: unknown; retryAfterMs?: number };
    if (status === 429 && !permanent && !handler.atMostOnce) {
      const rateLimited = data.rateLimited ?? 0;
      const delayMs = rateLimitedDelayMs(rateLimited, retryAfterMs);
      const at = Date.now() + delayMs;
      if (at < deadline) {
        await reschedule(
          delivery,
          { ...data, slot: undefined, rateLimited: rateLimited + 1 },
          at,
          errorMessage,
        );
        jobLogger.info({ ...errorLogFields(err), delayMs }, "Delivery rate-limited by the target - rescheduled");
        return;
      }
      errorMessage += " (still rate-limited at the end of the 24 hour retry window)";
      permanent = true;
    }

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
      await notifyFailure(delivery.channelId, updated.updatedAt);
      return;
    }

    if (updated.attempts >= MAX_RETRIES) {
      jobLogger[external ? "info" : "error"]({ ...errorLogFields(err), ...(!external && { err }), attempts: updated.attempts, maxRetries: MAX_RETRIES }, "Delivery permanently failed");
      await notifyFailure(delivery.channelId, updated.updatedAt);
    } else {
      jobLogger[external ? "info" : "warn"]({ ...errorLogFields(err), ...(!external && { err }), attempts: updated.attempts }, "Delivery failed, will retry");
      // pg-boss records the thrown error on its OTel span: the provider's response stays in
      // Delivery.lastError, the span only gets the error name.
      throw new DeliveryRetryError(`Delivery failed: ${errorLogFields(err).errorName}`);
    }
  }
}
