import { prisma } from "@/lib/db";
import { errorLogFields } from "@/channels/errors";
import { recordAudit } from "@/lib/audit";
import { isBillingEnabled } from "@/lib/billing/paddle";
import { projectsNearLimit, type NearLimitProject } from "@/lib/billing/near-limit";
import { isMailerConfigured, sendMail } from "@/lib/email/mailer";
import { quotaWarningEmailTemplate } from "@/lib/email/templates";
import { truncate } from "@/channels/truncate";
import { logger as rootLogger } from "@/lib/logger";
import { enforceRateLimit, RateLimitError } from "@/lib/rate-limit";

const logger = rootLogger.child({ component: "worker", task: "quota-warning" });

const INTERVAL_MS = 15 * 60 * 1000;

/** The audit row doubles as the memory of what was sent: once per period and level, again after the limit was raised. */
async function alreadyWarned(project: NearLimitProject, percent: number): Promise<boolean> {
  const rows = await prisma.auditLog.findMany({
    where: { organizationId: project.id, action: "billing.quota_warning" },
    select: { metadata: true },
  });
  return rows.some(({ metadata }) => {
    const sent = metadata as { percent: number; limit: number; periodStart: string };
    return (
      sent.periodStart === project.periodStart.toISOString() && sent.percent >= percent && sent.limit >= project.limit
    );
  });
}

/**
 * Emails the owners and admins of projects at 80 % and at 100 % of their message quota. Every
 * worker instance runs it: a rate-limit row claims each warning, so only one sends it.
 */
export async function sendQuotaWarnings(): Promise<void> {
  for (const project of await projectsNearLimit()) {
    const percent = project.used >= project.limit ? 100 : 80;
    if (await alreadyWarned(project, percent)) continue;
    try {
      await enforceRateLimit(`app:quotaWarning:${project.id}:${percent}:${project.limit}`, 1, 60 * 60_000);
    } catch (err) {
      if (err instanceof RateLimitError) continue;
      throw err;
    }

    const recipients = await prisma.user.findMany({
      where: {
        emailVerified: true,
        disabledAt: null,
        members: { some: { organizationId: project.id, role: { in: ["owner", "admin"] } } },
      },
      select: { id: true, email: true },
    });
    const name = truncate(project.name, 100);
    const subject = percent === 100 ? `${name} has reached its message quota` : `${name} has used 80% of its message quota`;
    const html = quotaWarningEmailTemplate({
      projectName: name,
      used: project.used,
      limit: project.limit,
      // A past_due subscription runs on past its period end: no date then.
      resetsAt: project.periodEnd > new Date() ? project.periodEnd : null,
      appUrl: process.env.BETTER_AUTH_URL || "http://localhost:3000",
    });
    let sent = 0;
    for (const user of recipients) {
      try {
        await sendMail(user.email, `${subject} - Alphorn`, html);
        sent++;
      } catch (err) {
        // Not the message: SMTP rejections usually quote the recipient address.
        logger.error({ organizationId: project.id, userId: user.id, ...errorLogFields(err) }, "Quota warning email failed");
      }
    }
    // Nothing went out: tried again once the claim has run out.
    if (sent === 0) continue;

    await recordAudit({
      orgId: project.id,
      actor: { type: "system", label: "Quota warning" },
      action: "billing.quota_warning",
      target: { type: "project", id: project.id, name: project.name },
      metadata: { percent, used: project.used, limit: project.limit, periodStart: project.periodStart.toISOString() },
      context: {},
    });
    logger.info({ organizationId: project.id, percent, recipients: sent }, "Quota warning sent");
  }
}

export function startQuotaWarnings() {
  // Self-hosted has no quota.
  if (!isBillingEnabled()) return;
  if (!isMailerConfigured()) {
    logger.info("Quota warnings disabled, SMTP is not configured on the worker");
    return;
  }

  let running = false;
  async function run() {
    if (running) return; // many mails over a slow SMTP server can outlast the interval
    running = true;
    try {
      await sendQuotaWarnings();
    } catch (err) {
      logger.error({ err }, "Quota warnings failed");
    } finally {
      running = false;
    }
  }

  run();
  setInterval(run, INTERVAL_MS);
}
