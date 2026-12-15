"use server";

import { z } from "zod";
import { prisma } from "@/lib/db";
import { requireAdminOrOwner } from "@/lib/auth/server";
import { AUDIT_ACTIONS, type AuditAction } from "@/lib/audit-catalog";

const PAGE_SIZE = 50;

const filterSchema = z.object({
  action: z.enum(Object.keys(AUDIT_ACTIONS) as [AuditAction, ...AuditAction[]]).optional(),
  // "admin" | "system" | a user id
  actor: z.string().min(1).max(100).optional(),
  cursor: z.uuid().optional(),
});

export async function getAuditLogPage(filters: z.input<typeof filterSchema>) {
  const { orgId } = await requireAdminOrOwner();
  const { action, actor, cursor } = filterSchema.parse(filters);

  const rows = await prisma.auditLog.findMany({
    where: {
      organizationId: orgId,
      ...(action && { action }),
      ...(actor === "admin" || actor === "system"
        ? { actorType: actor }
        : actor
          ? { actorType: "user", actorUserId: actor }
          : {}),
      ...(cursor && { id: { lt: cursor } }),
    },
    select: {
      id: true,
      createdAt: true,
      actorType: true,
      actorUserId: true,
      actorLabel: true,
      actorUser: { select: { name: true } },
      action: true,
      targetType: true,
      targetId: true,
      targetName: true,
      metadata: true,
      ip: true,
    },
    orderBy: { id: "desc" },
    take: PAGE_SIZE + 1,
  });

  const page = rows.slice(0, PAGE_SIZE);
  return {
    rows: page,
    nextCursor: rows.length > PAGE_SIZE ? page[PAGE_SIZE - 1].id : null,
  };
}
