import { prisma } from "@/lib/db";
import { getChannel } from "@/channels";
import { logger as rootLogger } from "@/lib/logger";
import { errorLogFields, isExternalDeliveryError } from "@/channels/errors";
import { decryptJson } from "@/lib/crypto/secrets";

/**
 * The failed delivery, already loaded by the caller with its channel and the
 * message's webhook name. Passed in to avoid a redundant refetch.
 */
export interface FailedDelivery {
  id: string;
  channelId: string;
  attempts: number;
  lastError: string | null;
  channel: { name: string; type: string; organizationId: string };
  message: { title: string | null; webhook: { name: string } };
}

/**
 * Check if the organization has a failure notification channel configured.
 * If so, send a failure alert.
 */
export async function notifyFailure(delivery: FailedDelivery): Promise<void> {
  const logger = rootLogger.child({ component: "worker", deliveryId: delivery.id });

  const orgId = delivery.channel.organizationId;
  // Set once the failure channel is known, for the catch's log context.
  let failureChannel: { id: string; type: string } | undefined;

  try {
    const settings = await prisma.organizationSettings.findUnique({
      where: { organizationId: orgId },
    });

    if (!settings?.failureNotificationChannelId) {
      logger.debug({ organizationId: orgId }, "No failure notification channel configured");
      return;
    }

    // Don't create infinite loops - skip if the failure channel is the same as the failed channel
    if (settings.failureNotificationChannelId === delivery.channelId) return;

    const channel = await prisma.channel.findUnique({
      where: { id: settings.failureNotificationChannelId },
    });

    if (!channel || !channel.enabled || channel.deletedAt) return;
    failureChannel = channel;

    const handler = getChannel(channel.type);
    if (!handler) return;

    // Parse first so the failure channel gets the same Zod defaults/coercion
    // every other send path applies (mirrors deliver.ts). A parse failure or
    // unknown handler is swallowed by the catch - a broken failure channel
    // must not crash the delivery that triggered this notification.
    const config = handler.configSchema.parse(decryptJson(channel.config));
    await handler.send(config, {
      title: "Delivery failed",
      message: [
        `Webhook: ${delivery.message.webhook.name}`,
        `Channel: ${delivery.channel.name} (${delivery.channel.type})`,
        ...(delivery.message.title ? [`Message: ${delivery.message.title}`] : []),
        `Error: ${delivery.lastError || "Unknown"}`,
        `Attempts: ${delivery.attempts}`,
      ].join("\n"),
    }, {
      channelId: channel.id,
      channelPublicId: channel.publicId,
      deliveryId: delivery.id,
    });
    logger.info(
      { failureChannelId: failureChannel.id, failureChannelType: failureChannel.type },
      "Failure notification sent"
    );
  } catch (err) {
    // Silently fail - we don't want failure notifications to cause more failures
    // Target-side failures log at info like deliver.ts; database errors and bugs stay loud.
    const external = isExternalDeliveryError(err);
    logger[external ? "info" : "error"]({ ...errorLogFields(err), ...(!external && { err }), failureChannelId: failureChannel?.id, failureChannelType: failureChannel?.type }, "Failed to send failure notification");
  }
}
