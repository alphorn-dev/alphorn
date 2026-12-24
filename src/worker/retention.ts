import { prisma } from "@/lib/db";
import { isBillingEnabled } from "@/lib/billing/paddle";
import { getPlanLimits } from "@/lib/billing/plans";
import { limitsForSubscription } from "@/lib/billing/subscription";
import { logger } from "@/lib/logger";
import { heartbeat } from "@/lib/heartbeat";

const SWEEP_INTERVAL_MS = 60 * 60 * 1000; // 1 hour
const DELETE_BATCH_SIZE = 1000;

/**
 * Delete the orgs' messages older than `cutoff` (deliveries cascade) in small
 * batches, so a first run or a plan downgrade never becomes one huge DELETE
 * holding locks for minutes. SKIP LOCKED lets every worker instance run the
 * sweep at once without blocking each other on the same rows. Rows locked at
 * that moment stay for the next sweep, or for the cascade when the project is
 * being deleted.
 */
export async function deleteMessagesBefore(orgIds: string[], cutoff: Date): Promise<number> {
  return inBatches(() => prisma.$executeRaw`
    DELETE FROM "Message" WHERE "id" IN (
      SELECT "id" FROM "Message"
      WHERE "organizationId" = ANY(${orgIds}::text[]) AND "createdAt" < ${cutoff}
      LIMIT ${DELETE_BATCH_SIZE}
      FOR UPDATE SKIP LOCKED
    )
  `);
}

/** Repeats a delete limited to DELETE_BATCH_SIZE rows until it finds less than a full batch. */
async function inBatches(deleteBatch: () => Promise<number>): Promise<number> {
  let total = 0;
  for (;;) {
    const deleted = await deleteBatch();
    total += deleted;
    if (deleted < DELETE_BATCH_SIZE) return total;
  }
}

/** Self-hosted: MESSAGE_RETENTION_DAYS, or null to keep messages forever (unset or invalid). */
function selfHostedRetentionDays(): number | null {
  const raw = process.env.MESSAGE_RETENTION_DAYS?.trim();
  if (!raw) return null;
  if (/^[1-9]\d{0,4}$/.test(raw)) return Number(raw);
  logger.error({ component: "retention" }, "MESSAGE_RETENTION_DAYS must be a whole number from 1 to 99999, no messages are deleted");
  return null;
}

export function startRetentionSweep() {
  const billing = isBillingEnabled();
  const fixedDays = billing ? null : selfHostedRetentionDays();
  if (!billing && fixedDays === null) {
    logger.info({ component: "retention" }, "Retention sweep disabled, messages are kept forever");
    return;
  }

  logger.info({ component: "retention" }, "Starting retention sweep");

  async function sweep() {
    void heartbeat(process.env.HEARTBEAT_RETENTION_URL, "start");
    try {
      // Hosted: per project, by plan. Self-hosted: the same period for all.
      const orgs = await prisma.organization.findMany({
        select: {
          id: true,
          subscription: {
            select: {
              plan: true,
              status: true,
              currentPeriodEnd: true,
              overrideMessageLimit: true,
              overrideWebhookLimit: true,
              overrideChannelLimit: true,
              overrideRetentionDays: true,
              purchasedPacks: true,
              manualPlanExpiresAt: true,
              paddleSubscriptionId: true,
            },
          },
        },
      });

      // Group orgs by their effective retention window so each distinct
      // window gets a single batched delete, instead of one per org per sweep.
      const orgIdsByRetentionDays = new Map<number, string[]>();
      for (const org of orgs) {
        // Effective plan: a paused or lapsed subscription retains like free.
        const retentionDays =
          fixedDays ??
          (org.subscription
            ? limitsForSubscription(org.subscription).retentionDays
            : getPlanLimits("free").retentionDays);
        if (retentionDays === null) continue; // unlimited retention
        const orgIds = orgIdsByRetentionDays.get(retentionDays);
        if (orgIds) {
          orgIds.push(org.id);
        } else {
          orgIdsByRetentionDays.set(retentionDays, [org.id]);
        }
      }

      for (const [retentionDays, orgIds] of orgIdsByRetentionDays) {
        const cutoff = new Date();
        cutoff.setDate(cutoff.getDate() - retentionDays);

        const deleted = await deleteMessagesBefore(orgIds, cutoff);

        if (deleted > 0) {
          logger.info(
            {
              component: "retention",
              orgCount: orgIds.length,
              deleted,
              retentionDays,
            },
            "Swept old messages",
          );
        }
      }

      // Usage counters only matter for the current billing period (at most
      // ~31 days); keep two months for support lookups. Self-hosted keeps them
      // for the admin reports (deleteExpiredRows).
      if (billing) {
        const counterCutoff = new Date();
        counterCutoff.setDate(counterCutoff.getDate() - 62);
        await prisma.usageCounter.deleteMany({ where: { hour: { lt: counterCutoff } } });
      }
      void heartbeat(process.env.HEARTBEAT_RETENTION_URL, "success");
    } catch (err) {
      logger.error({ component: "retention", err }, "Retention sweep failed");
      void heartbeat(process.env.HEARTBEAT_RETENTION_URL, "fail", "Retention sweep failed");
    }
  }

  // Run immediately, then every hour
  sweep();
  setInterval(sweep, SWEEP_INTERVAL_MS);
}

const AUDIT_RETENTION_DAYS = 365;

// Fixed periods, on hosted and self-hosted alike.
const SESSION_GRACE_DAYS = 7; // after expiry
const INVITE_LINK_GRACE_DAYS = 90; // after expiry (7 days after creation, used or not)
// Longer than the 12 months the admin reports look back (usage per month, webhooks and channels
// created per month including deleted ones). PaddleEvent stops an event from being applied twice,
// and Paddle can replay events for 90 days.
const HISTORY_DAYS = 400;

function daysAgo(days: number): Date {
  const date = new Date();
  date.setDate(date.getDate() - days);
  return date;
}

/**
 * Rows nothing reads any more. Messages are not touched: a soft-deleted webhook or channel stays
 * as long as it has messages or deliveries, which is forever where messages are kept forever.
 */
async function deleteExpiredRows() {
  const limit = DELETE_BATCH_SIZE;
  const history = daysAgo(HISTORY_DAYS);
  const count = async (deleted: Promise<{ count: number }>) => (await deleted).count;

  const sessions = await inBatches(() =>
    count(prisma.session.deleteMany({ where: { expiresAt: { lt: daysAgo(SESSION_GRACE_DAYS) } }, limit })),
  );
  const verifications = await inBatches(() =>
    count(prisma.verification.deleteMany({ where: { expiresAt: { lt: daysAgo(1) } }, limit })),
  );
  const inviteLinks = await inBatches(() =>
    count(prisma.inviteLink.deleteMany({ where: { expiresAt: { lt: daysAgo(INVITE_LINK_GRACE_DAYS) } }, limit })),
  );
  const paddleEvents = await inBatches(() =>
    count(prisma.paddleEvent.deleteMany({ where: { createdAt: { lt: history } }, limit })),
  );
  // Hosted deletes these after 62 days already (startRetentionSweep).
  const usageCounters = await inBatches(() =>
    count(prisma.usageCounter.deleteMany({ where: { hour: { lt: history } }, limit })),
  );
  // Raw SQL: NOT EXISTS looks up each row in the index of the large table.
  const webhooks = await prisma.$executeRaw`
    DELETE FROM "Webhook" w WHERE w."deletedAt" < ${history}
      AND NOT EXISTS (SELECT 1 FROM "Message" m WHERE m."webhookId" = w."id")
  `;
  const channels = await prisma.$executeRaw`
    DELETE FROM "Channel" c WHERE c."deletedAt" < ${history}
      AND NOT EXISTS (SELECT 1 FROM "Delivery" d WHERE d."channelId" = c."id")
  `;

  const deleted = { sessions, verifications, inviteLinks, paddleEvents, usageCounters, webhooks, channels };
  if (Object.values(deleted).some((n) => n > 0)) {
    logger.info({ component: "retention", deleted }, "Swept expired rows");
  }
}

/** Audit rows and the operator log (AdminAction) live for a fixed year on hosted and self-hosted alike, so this is not billing-gated. Also runs deleteExpiredRows(). */
export function startAuditRetention() {
  async function sweep() {
    try {
      const cutoff = new Date();
      cutoff.setDate(cutoff.getDate() - AUDIT_RETENTION_DAYS);
      const { count } = await prisma.auditLog.deleteMany({ where: { createdAt: { lt: cutoff } } });
      if (count > 0) {
        logger.info({ component: "retention", deleted: count }, "Swept old audit log rows");
      }
      const admin = await prisma.adminAction.deleteMany({ where: { createdAt: { lt: cutoff } } });
      if (admin.count > 0) {
        logger.info({ component: "retention", deleted: admin.count }, "Swept old admin action rows");
      }
    } catch (err) {
      logger.error({ component: "retention", err }, "Audit log retention failed");
    }
    try {
      await deleteExpiredRows();
    } catch (err) {
      logger.error({ component: "retention", err }, "Cleanup of expired rows failed");
    }
  }

  sweep();
  setInterval(sweep, SWEEP_INTERVAL_MS);
}
