import { getQueue, DELIVERY_QUEUE } from "@/lib/queue";
import { DeliveryRetryError, handleDelivery, type DeliveryJobData } from "./deliver";
import { handleFailureAlert } from "./failure-alert";
import { FAILURE_ALERT_QUEUE, type FailureAlertJobData } from "./failure-notifier";
import { startSweep } from "./sweep";
import { startAuditRetention, startRetentionSweep } from "./retention";
import { startPlanExpiry } from "./plan-expiry";
import { startQuotaWarnings } from "./quota-warning";
import type { Job } from "pg-boss";
import { logger } from "@/lib/logger";

// Import channels to trigger registration
import "@/channels";

export async function startWorker() {
  const queue = await getQueue();

  const options = {
    retryLimit: 5,
    retryDelay: 30,
    retryBackoff: true,
    expireInSeconds: 300,       // 5 min timeout per active job
    deleteAfterSeconds: 604800, // purge completed jobs after 7 days
    retentionSeconds: 1209600,  // drop unstarted jobs after 14 days
    notify: true,               // NOTIFY on job create → workers wake immediately
                                // instead of waiting out the poll. Works with the
                                // useListenNotify pg-boss instance in src/lib/queue.ts.
  };
  // createQueue is a no-op for an existing queue, so changed options would
  // never reach a deployed database without the updateQueue.
  for (const name of [DELIVERY_QUEUE, FAILURE_ALERT_QUEUE]) {
    await queue.createQueue(name, options);
    await queue.updateQueue(name, options);
  }

  const concurrency = Number(process.env.WORKER_CONCURRENCY) || 20;
  await queue.work<DeliveryJobData>(
    DELIVERY_QUEUE,
    // With NOTIFY on, a slot otherwise sleeps out the 30 s backstop poll after every job, even
    // with more jobs waiting: one insert of many jobs sends a single notification.
    // The group is the channel: one with a hanging target gets at most a quarter of the slots, the
    // rest stay free for the other channels. Jobs without a group (queued by an older version) are
    // not limited.
    {
      localConcurrency: concurrency,
      localGroupConcurrency: Math.ceil(concurrency / 4),
      burstWhenBatchFull: true,
    },
    async (jobs: Job<DeliveryJobData>[]) => {
      await Promise.all(
        jobs.map(async (job) => {
          try {
            await handleDelivery(job.data);
          } catch (err) {
            // pg-boss only marks the job failed. Retries are logged by handleDelivery; anything
            // else (a database error) would otherwise leave no log line or Sentry event.
            if (!(err instanceof DeliveryRetryError)) {
              logger.error({ err, component: "worker", deliveryId: job.data.deliveryId }, "Delivery job failed");
            }
            throw err;
          }
        }),
      );
    }
  );

  // Apart from the deliveries: a backlog of them must not hold up the alert about it. One slot per
  // alert channel, so a hanging one does not block the others.
  await queue.work<FailureAlertJobData>(
    FAILURE_ALERT_QUEUE,
    { localConcurrency: 2, localGroupConcurrency: 1, burstWhenBatchFull: true },
    async (jobs: Job<FailureAlertJobData>[]) => {
      for (const job of jobs) {
        try {
          await handleFailureAlert(job.data);
        } catch (err) {
          if (!(err instanceof DeliveryRetryError)) {
            logger.error({ err, component: "worker", channelId: job.data.channelId }, "Failure notification job failed");
          }
          throw err;
        }
      }
    },
  );

  startSweep();
  startRetentionSweep();
  startAuditRetention();
  startPlanExpiry();
  startQuotaWarnings();

  logger.info({ component: "worker", concurrency }, "Worker started");
}
