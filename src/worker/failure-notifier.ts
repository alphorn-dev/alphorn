import { prisma } from "@/lib/db";
import { getQueue } from "@/lib/queue";
import { logger as rootLogger } from "@/lib/logger";

export const FAILURE_ALERT_QUEUE = "failure-alert";

// At most one alert per failed channel in each of these (clock-aligned) windows. The first failure
// alerts at once, the ones after it share one alert at the start of the next window.
const ALERT_WINDOW_SECONDS = 15 * 60;

/** Ids only: channel configs and provider errors stay out of the job table. */
export interface FailureAlertJobData {
  /** Identifies this alert through every retry and reschedule, so providers can drop repeats. */
  alertId: string;
  /** The channel whose deliveries failed. */
  channelId: string;
  /** The alert covers every failure since then (ISO time). */
  since: string;
  /** Send slot already reserved for this job, in ms. */
  slot?: number;
  /** How often the alert channel answered 429 so far. */
  rateLimited?: number;
}

/** The project's failure notification channel, null when none is set or `channelId` is that channel. */
export async function findFailureChannelId(channelId: string): Promise<string | null> {
  const channel = await prisma.channel.findFirst({
    where: { id: channelId, deletedAt: null },
    select: { organization: { select: { settings: { select: { failureNotificationChannelId: true } } } } },
  });
  const id = channel?.organization.settings?.failureNotificationChannelId ?? null;
  return id === channelId ? null : id;
}

/**
 * Queue an alert for deliveries of `channelId` that failed for good at or after `since`, if the
 * project has a failure notification channel. Never throws: the failure is already recorded.
 */
export async function notifyFailure(channelId: string, since: Date): Promise<void> {
  try {
    const failureChannelId = await findFailureChannelId(channelId);
    if (!failureChannelId) return;

    const queue = await getQueue();
    const data: FailureAlertJobData = { alertId: `alert-${crypto.randomUUID()}`, channelId, since: since.toISOString() };
    // Null (nothing inserted) when the next window's alert is already queued: it will count this one.
    await queue.send(FAILURE_ALERT_QUEUE, data, {
      singletonKey: channelId,
      singletonSeconds: ALERT_WINDOW_SECONDS,
      singletonNextSlot: true,
      group: { id: failureChannelId },
    });
  } catch (err) {
    rootLogger.error({ err, component: "worker", channelId }, "Failed to queue failure notification");
  }
}
