import { isIP } from "node:net";
import { prisma } from "@/lib/db";
import { logger } from "@/lib/logger";
import { requestContext, security } from "@/lib/security";
import type { AuditAction } from "@/lib/audit-catalog";

type Actor =
  /** `deleted`: the account is gone (account deletion), so the row cannot link to it. */
  | { type: "user"; userId: string; deleted?: true }
  | { type: "admin"; userId: string }
  | { type: "system"; label: string };

type Context = { ip?: string; country?: string; userAgent?: string; route?: string };

export const ADMIN_LABEL = "Alphorn admin";

/**
 * Appends one row to the project's audit log, then reports the change to Pulseward.
 * Call it after the mutation succeeded. Never throws: a failed insert is logged and the
 * user's action stays successful. `metadata` is stored only, never sent to Pulseward or logged.
 *
 * `context`: given (hooks, route handlers, system actors) it is used as-is; omitted (server
 * actions) it comes from `requestContext()`. ponytail: only mutation paths call this, never
 * render, so catching the out-of-scope rejection cannot hide a dynamic-render bailout.
 */
export async function recordAudit(args: {
  orgId: string;
  actor: Actor;
  action: AuditAction;
  target?: { type: string; id: string; name?: string };
  metadata?: Record<string, string | number | boolean | string[] | null>;
  severity?: "low" | "medium" | "high";
  context?: Context;
  /** Legacy Pulseward event name, target and attributes, so existing events stay identical. */
  pulseward?: { action?: string; target?: string; attributes?: Record<string, string> };
}): Promise<void> {
  const { orgId, actor, action, target, metadata, severity, pulseward } = args;
  const context: Context = args.context ?? (await requestContext().catch(() => ({})));
  try {
    await prisma.auditLog.create({
      data: {
        organizationId: orgId,
        actorType: actor.type,
        actorUserId: actor.type === "user" && !actor.deleted ? actor.userId : null,
        actorLabel:
          actor.type === "admin" ? ADMIN_LABEL : actor.type === "system" ? actor.label : null,
        action,
        targetType: target?.type ?? null,
        targetId: target?.id ?? null,
        targetName: target?.name ?? null,
        metadata,
        // Operator IPs must not reach tenants who can read this log. isIP: without a proxy that
        // overwrites X-Forwarded-For the caller picks the text.
        ip: actor.type === "user" && context.ip && isIP(context.ip) ? context.ip : null,
      },
    });
  } catch (err) {
    logger.error({ component: "audit", orgId, action, err }, "Audit log insert failed");
  }
  void security.adminAction({
    ...(actor.type !== "system" && { userId: actor.userId }),
    action: pulseward?.action ?? action,
    target: pulseward?.target ?? (target ? `${target.type}:${target.id}` : undefined),
    severity,
    attributes: pulseward?.attributes,
    ...context,
  });
}
