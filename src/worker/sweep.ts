import { prisma } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";
import { getQueue, DELIVERY_QUEUE } from "@/lib/queue";
import { MAX_DELIVERY_AGE_MS, MAX_RETRIES } from "./deliver";
import { notifyFailure } from "./failure-notifier";
import { getChannel } from "@/channels/registry";
import { logger as rootLogger } from "@/lib/logger";
import { heartbeat } from "@/lib/heartbeat";

const logger = rootLogger.child({ component: "worker", task: "sweep" });

const SWEEP_INTERVAL_MS = 60_000;
const REENQUEUE_AFTER_MS = 120_000;  // first re-enqueue of a row resent from FAILED, idle for 2 min
const STALE_AFTER_MS = 300_000;      // mark as STALE after 5 min - shown as undelivered
const EXPIRE_LOOKBACK_MS = 3 * 86_400_000; // how far back expired rows are looked for: they stay
                                             // STALE, without a bound every tick rereads them all
const REENQUEUE_PACE_MS = 900_000;   // after that, re-enqueue a given row at most once per 15 min
const SWEEP_BATCH = 500;
const PROCESSING_STUCK_MS = 600_000; // pg-boss job expiry is 300s (expireInSeconds in
                                     // ./index.ts) - 10 min is safely past any live job
const STUCK_FAILED_AFTER_MS = 600_000; // 10 min - safely past pg-boss's 30s-with-backoff
                                       // retry cadence, so live retries are not disturbed

export const EXPIRED_ERROR = "Expired: undelivered after 24 hours";
const REENQUEUED_NOTE = "Re-enqueued by sweep";

const claimSelect = {
  id: true,
  createdAt: true,
  attempts: true,
  channelId: true,
  channel: { select: { type: true } },
  message: { select: { webhook: { select: { publicId: true } } } },
} as const;

// Oldest first; without an orderBy, Prisma sorts by id and Postgres may walk the whole primary key.
function findCandidates(where: Prisma.DeliveryWhereInput) {
  return prisma.delivery.findMany({ where, select: { id: true }, orderBy: { createdAt: "asc" }, take: SWEEP_BATCH });
}

/**
 * Update all rows matching `where`, SWEEP_BATCH per statement, so a big backlog does not hold its
 * row locks in one long UPDATE. `data` must make the filter false, or this does not end. Returns
 * the channel of each updated row: like in claimRows, only one instance gets it.
 */
async function updateInBatches(where: Prisma.DeliveryWhereInput, data: Prisma.DeliveryUpdateManyMutationInput) {
  const channelIds: string[] = [];
  let candidates;
  do {
    candidates = await findCandidates(where);
    if (candidates.length === 0) break;
    const updated = await prisma.delivery.updateManyAndReturn({
      where: { ...where, id: { in: candidates.map((d) => d.id) } },
      data,
      select: { channelId: true },
    });
    channelIds.push(...updated.map((d) => d.channelId));
  } while (candidates.length === SWEEP_BATCH);
  return channelIds;
}

/** One alert per channel whose deliveries were given up in this sweep, since `since`. */
async function notifyGivenUp(channelIds: string[], since: Date) {
  // A disabled channel is no failure worth alerting on, same as in deliver.ts.
  const channels = await prisma.channel.findMany({
    where: { id: { in: [...new Set(channelIds)] }, enabled: true },
    select: { id: true },
  });
  for (const { id } of channels) await notifyFailure(id, since);
}

/**
 * Pick up to SWEEP_BATCH rows matching `where` and mark them with `data` in one
 * UPDATE that repeats the filter. `data` must make the filter false: Postgres
 * re-checks the WHERE on rows another instance updated meanwhile, so each row
 * is returned to one sweep only, and the next tick does not pick it again.
 */
async function claimRows(where: Prisma.DeliveryWhereInput, data: Prisma.DeliveryUpdateManyMutationInput) {
  const candidates = await findCandidates(where);
  if (candidates.length === 0) return [];
  return prisma.delivery.updateManyAndReturn({
    where: { ...where, id: { in: candidates.map((d) => d.id) } },
    data,
    select: claimSelect,
  });
}

// Reconstruct the loop-detection trace from this webhook's publicId (the
// same trace a fresh direct ingest here would sign). Upstream cross-instance
// hops from the original request header are not persisted, so a re-enqueued
// row starts hop-counting from this webhook only. That is acceptable for the
// rare orphan/stuck-recovery path.
async function enqueue(rows: { id: string; channelId: string; message: { webhook: { publicId: string } } }[]) {
  const queue = await getQueue();
  await queue.insert(
    DELIVERY_QUEUE,
    rows.map((d) => ({ data: { deliveryId: d.id, trace: [d.message.webhook.publicId] }, group: { id: d.channelId } })),
  );
}

/**
 * Periodically find deliveries stuck in the pipeline (never picked up, or
 * orphaned by a worker crash) and mark, re-enqueue, or expire them.
 */
export function startSweep() {
  let running = false;
  const interval = setInterval(async () => {
    if (running) return; // a slow sweep must not pile up on itself
    running = true;
    try {
      await markStaleDeliveries();
      await reenqueueOrphanedDeliveries();
      await recoverStuckProcessing();
      await recoverLostFailedDeliveries();
      await giveUpFailedDeliveries();
      await expireUndeliveredDeliveries();
      // Every worker instance pings: the monitor stays up while at least one worker runs.
      void heartbeat(process.env.HEARTBEAT_SWEEP_URL, "success");
    } catch (err) {
      logger.error({ err }, "Sweep failed");
      void heartbeat(process.env.HEARTBEAT_SWEEP_URL, "fail", "Sweep failed");
    } finally {
      running = false;
    }
  }, SWEEP_INTERVAL_MS);

  interval.unref();
  logger.info({ intervalMs: SWEEP_INTERVAL_MS }, "Orphan sweep started");
}

/**
 * Deliveries still PENDING with 0 attempts after 5 minutes are marked STALE so
 * they show up in the dashboard as undelivered. They stay claimable and get
 * re-enqueued until they are 24 hours old. A rate-limited delivery is not stale
 * while it waits: deliver.ts sets its updatedAt to the time it is due. This
 * update also bumps updatedAt, which merely delays the row's first paced
 * re-enqueue - acceptable.
 */
async function markStaleDeliveries() {
  const staleThreshold = new Date(Date.now() - STALE_AFTER_MS);

  const { length: count } = await updateInBatches(
    {
      status: "PENDING",
      attempts: 0,
      createdAt: { lt: staleThreshold },
      updatedAt: { lt: staleThreshold },
    },
    {
      status: "STALE",
      lastError: "Delivery was never picked up by a worker",
    },
  );

  if (count > 0) {
    logger.warn({ count, staleDurationMs: STALE_AFTER_MS }, "Marked stale deliveries");
  }
}

/**
 * Deliveries PENDING or STALE that no job is going to pick up get re-enqueued
 * while within the 24h retry window: the pg-boss insert failed at creation or
 * after a resend, or the job was lost/expired during worker downtime. A row
 * resent from FAILED (attempts > 0, lastError cleared) is re-enqueued once it
 * has been idle for 2 minutes. Everything else, including fresh rows, at most
 * once per 15 minutes: such a row may just be waiting in a queue backlog, and
 * a second job would retry a transient failure without backoff. For a
 * rate-limited row both times count from when it is due (its updatedAt). The
 * "Re-enqueued by sweep" note bumps updatedAt.
 */
async function reenqueueOrphanedDeliveries() {
  const reenqueueThreshold = new Date(Date.now() - REENQUEUE_AFTER_MS);
  const maxAgeThreshold = new Date(Date.now() - MAX_DELIVERY_AGE_MS);
  const paceThreshold = new Date(Date.now() - REENQUEUE_PACE_MS);

  const orphaned = await claimRows(
    {
      status: { in: ["PENDING", "STALE"] },
      createdAt: { gte: maxAgeThreshold },
      OR: [
        { attempts: { gt: 0 }, lastError: null, updatedAt: { lt: reenqueueThreshold } },
        { updatedAt: { lt: paceThreshold } },
      ],
    },
    { lastError: REENQUEUED_NOTE, updatedAt: new Date() },
  );
  if (orphaned.length === 0) return;

  await enqueue(orphaned);
  logger.info({ count: orphaned.length }, "Re-enqueued orphaned deliveries");
}

/**
 * A worker crash mid-send leaves rows PROCESSING forever - the pg-boss retry
 * sees them as not claimable and gives up. After 10 minutes no live job can
 * still hold the row: mark it FAILED and re-enqueue it, unless it has no
 * attempts left or is past the 24h retry window, in which case it stays FAILED
 * without re-enqueue. An
 * at-most-once channel may already have acted on the request, so its rows also
 * stay FAILED (deliver.ts exhausted their attempts before sending).
 */
async function recoverStuckProcessing() {
  const stuckThreshold = new Date(Date.now() - PROCESSING_STUCK_MS);
  const maxAgeThreshold = new Date(Date.now() - MAX_DELIVERY_AGE_MS);

  const since = new Date();
  const stuck = await claimRows(
    { status: "PROCESSING", updatedAt: { lt: stuckThreshold } },
    { status: "FAILED", lastError: "Worker crashed or job expired mid-delivery" },
  );
  if (stuck.length === 0) return;

  const retryable = stuck.filter(
    (d) => d.attempts < MAX_RETRIES && d.createdAt >= maxAgeThreshold && !getChannel(d.channel.type)?.atMostOnce,
  );
  if (retryable.length > 0) await enqueue(retryable);
  // The ones past the window but with attempts left are given up by giveUpFailedDeliveries.
  const exhausted = stuck.filter((d) => d.attempts >= MAX_RETRIES);
  if (exhausted.length > 0) await notifyGivenUp(exhausted.map((d) => d.channelId), since);

  logger.warn({ count: stuck.length, reenqueued: retryable.length }, "Recovered stuck PROCESSING deliveries");
}

/**
 * FAILED rows still have retries left, but if the queue was purged or the
 * process crashed after writing FAILED but before pg-boss rescheduled the
 * retry, that job is gone and the row sits FAILED forever. Re-enqueue FAILED
 * rows with retries remaining that have been idle past the live-retry window
 * and are still within the 24h retry window. The idempotent claim in
 * ./deliver.ts makes a double-fire with a still-live retry harmless.
 * Time-based staleness is a proxy for "job lost": we do not query pg-boss
 * job state. Upgrade to querying the job table if false re-enqueues ever
 * matter.
 */
async function recoverLostFailedDeliveries() {
  const stuckThreshold = new Date(Date.now() - STUCK_FAILED_AFTER_MS);
  const maxAgeThreshold = new Date(Date.now() - MAX_DELIVERY_AGE_MS);

  // Bumping updatedAt (lastError keeps the provider's error for the UI) holds
  // the row back for another 10 minutes while its new job waits in a backlog.
  const lost = await claimRows(
    {
      status: "FAILED",
      attempts: { lt: MAX_RETRIES },
      updatedAt: { lt: stuckThreshold },
      createdAt: { gte: maxAgeThreshold },
    },
    { updatedAt: new Date() },
  );
  if (lost.length === 0) return;

  await enqueue(lost);
  logger.warn({ count: lost.length }, "Re-enqueued lost FAILED deliveries");
}

/**
 * FAILED rows with retries left whose 24 hours ran out (worker downtime, lost jobs): no retry ever
 * comes, so exhaust their attempts, which marks them as failed for good, and alert.
 */
async function giveUpFailedDeliveries() {
  const now = Date.now();
  const since = new Date(now);
  const channelIds = await updateInBatches(
    {
      status: "FAILED",
      attempts: { lt: MAX_RETRIES },
      updatedAt: { lt: new Date(now - STUCK_FAILED_AFTER_MS) },
      createdAt: { gte: new Date(now - EXPIRE_LOOKBACK_MS), lt: new Date(now - MAX_DELIVERY_AGE_MS) },
    },
    { attempts: MAX_RETRIES },
  );
  if (channelIds.length === 0) return;

  await notifyGivenUp(channelIds, since);
  logger.warn({ count: channelIds.length }, "Gave up FAILED deliveries past the retry window");
}

/**
 * STALE deliveries older than 24 hours are past the retry window - record why,
 * once (the lastError guard keeps this from rewriting the same rows every
 * tick). They stay STALE; the worker's claim in ./deliver.ts never sends
 * anything older than 24 hours. The same goes for PENDING ones: a resent or
 * rate-limited row with attempts > 0 whose job came too late.
 */
async function expireUndeliveredDeliveries() {
  const maxAgeThreshold = new Date(Date.now() - MAX_DELIVERY_AGE_MS);
  const since = new Date();

  const channelIds = await updateInBatches(
    {
      OR: [{ status: "STALE", lastError: { not: EXPIRED_ERROR } }, { status: "PENDING" }],
      createdAt: { gte: new Date(Date.now() - EXPIRE_LOOKBACK_MS), lt: maxAgeThreshold },
    },
    { status: "STALE", lastError: EXPIRED_ERROR },
  );

  if (channelIds.length > 0) {
    await notifyGivenUp(channelIds, since);
    logger.warn({ count: channelIds.length }, "Expired undelivered deliveries");
  }
}
