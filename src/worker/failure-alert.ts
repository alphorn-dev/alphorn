import { ZodError } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { getQueue } from "@/lib/queue";
import { reserveSlot } from "@/lib/rate-limit";
import { getChannel } from "@/channels";
import { errorLogFields, isExternalDeliveryError, isPermanentChannelError } from "@/channels/errors";
import { decryptJson } from "@/lib/crypto/secrets";
import { logger as rootLogger } from "@/lib/logger";
import {
  CHANNEL_DISABLED_ERROR,
  CHANNEL_RATE_LIMITS,
  DeliveryRetryError,
  MAX_DELIVERY_AGE_MS,
  MAX_RETRIES,
  SLOT_GRACE_MS,
  rateLimitedDelayMs,
} from "./deliver";
import { FAILURE_ALERT_QUEUE, findFailureChannelId, type FailureAlertJobData } from "./failure-notifier";
import { EXPIRED_ERROR } from "./sweep";

// Only bounds the index scan: a delivery fails for good at most a few days after it was created.
const FAILED_LOOKBACK_MS = 7 * 86_400_000;

/**
 * Send one queued failure alert. Runs under the alert channel's own rate limit and is retried by
 * pg-boss. An alert has no Delivery row, so a failed one never triggers another alert.
 */
export async function handleFailureAlert(data: FailureAlertJobData): Promise<void> {
  const since = new Date(data.since);

  // Read again: the setting or either channel may have changed while the job waited.
  const failureChannelId = await findFailureChannelId(data.channelId);
  if (!failureChannelId) return;
  const failed = await prisma.channel.findUniqueOrThrow({
    where: { id: data.channelId },
    select: { name: true, type: true, organizationId: true },
  });
  const channel = await prisma.channel.findFirst({
    where: { id: failureChannelId, organizationId: failed.organizationId, enabled: true, deletedAt: null },
  });
  const handler = channel && getChannel(channel.type);
  if (!channel || !handler) return;

  const logger = rootLogger.child({
    component: "worker",
    channelId: data.channelId,
    failureChannelId: channel.id,
    failureChannelType: channel.type,
  });
  const deadline = since.getTime() + MAX_DELIVERY_AGE_MS;
  const reschedule = async (job: FailureAlertJobData, at: number) => {
    const queue = await getQueue();
    await queue.insert(FAILURE_ALERT_QUEUE, [{ data: job, startAfter: new Date(at), group: { id: channel.id } }]);
  };

  const rateLimit = CHANNEL_RATE_LIMITS[channel.type];
  if (rateLimit && !(data.slot !== undefined && Date.now() - data.slot < SLOT_GRACE_MS)) {
    // The same key as the channel's own deliveries: they share the target's limit.
    const slot = await reserveSlot(`channel-slot:${channel.id}`, rateLimit.limit, rateLimit.windowMs, deadline);
    if (slot === null) {
      logger.info("Failure notification dropped - no send slot within 24 hours");
      return;
    }
    if (slot > Date.now()) {
      await reschedule({ ...data, slot }, slot);
      return;
    }
  }

  // Failed for good, as deliver.ts and sweep.ts leave such rows.
  const where: Prisma.DeliveryWhereInput = {
    channelId: data.channelId,
    updatedAt: { gte: since },
    createdAt: { gte: new Date(since.getTime() - FAILED_LOOKBACK_MS) },
    OR: [
      { status: "FAILED", attempts: { gte: MAX_RETRIES }, lastError: { not: CHANNEL_DISABLED_ERROR } },
      { status: "STALE", lastError: EXPIRED_ERROR },
    ],
  };
  const [count, latest] = await Promise.all([
    prisma.delivery.count({ where }),
    prisma.delivery.findFirst({
      where,
      orderBy: { updatedAt: "desc" },
      select: {
        attempts: true,
        lastError: true,
        message: { select: { title: true, webhook: { select: { name: true } } } },
      },
    }),
  ]);
  if (!latest) return; // resent or deleted meanwhile

  try {
    const config = handler.configSchema.parse(decryptJson(channel.config));
    await handler.send(
      config,
      {
        title: count > 1 ? `${count} deliveries failed` : "Delivery failed",
        message: [
          ...(count > 1
            ? [`${count} deliveries failed since ${since.toISOString().slice(0, 16).replace("T", " ")} UTC. The latest:`]
            : []),
          `Webhook: ${latest.message.webhook.name}`,
          `Channel: ${failed.name} (${failed.type})`,
          ...(latest.message.title ? [`Message: ${latest.message.title}`] : []),
          `Error: ${latest.lastError || "Unknown"}`,
          `Attempts: ${latest.attempts}`,
        ].join("\n"),
      },
      // A trace, even empty, makes deliveryId the idempotency key (see idempotencyKey()).
      { channelId: channel.id, channelPublicId: channel.publicId, deliveryId: data.alertId, trace: [] },
    );
    logger.info({ count }, "Failure notification sent");
  } catch (err) {
    // Target-side failures log at info like deliver.ts; bugs and a broken stored config stay loud.
    const external = isExternalDeliveryError(err);
    logger[external ? "info" : "error"](
      { ...errorLogFields(err), ...(!external && { err }) },
      "Failed to send failure notification",
    );
    if (isPermanentChannelError(err) || err instanceof ZodError) return;

    const { status, retryAfterMs } = (err ?? {}) as { status?: unknown; retryAfterMs?: number };
    if (status === 429) {
      const rateLimited = data.rateLimited ?? 0;
      const at = Date.now() + rateLimitedDelayMs(rateLimited, retryAfterMs);
      if (at < deadline) {
        await reschedule({ ...data, slot: undefined, rateLimited: rateLimited + 1 }, at);
      }
      return;
    }
    // pg-boss retries. Like in deliver.ts it gets the error name only, not the provider's response.
    throw new DeliveryRetryError(`Failure notification failed: ${errorLogFields(err).errorName}`);
  }
}
