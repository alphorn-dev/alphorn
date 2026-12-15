// Cross-tenant read of what instance admins did. Operator-only: import only from src/app/admin/.
import { z } from "zod";
import { prisma } from "@/lib/db";
import { ADMIN_ACTIONS, type AdminActionName } from "./admin-actions";

const PAGE_SIZE = 50;

// URL filters: anything invalid falls back to "no filter", so a stale or hand-edited link still opens.
export const adminLogFilterSchema = z.object({
  action: z
    .enum(Object.keys(ADMIN_ACTIONS) as [AdminActionName, ...AdminActionName[]])
    .optional()
    .catch(undefined),
  // "project:<id>" or "user:<id>"
  target: z
    .string()
    .regex(/^(project|user):[^\s:]{1,100}$/)
    .optional()
    .catch(undefined),
});
export type AdminLogFilters = z.infer<typeof adminLogFilterSchema>;

const pageSchema = adminLogFilterSchema.extend({ cursor: z.uuid().optional() });

export async function getAdminLogPage(input: z.input<typeof pageSchema>) {
  const { action, target, cursor } = pageSchema.parse(input);
  const [targetType, targetId] = target?.split(":") ?? [];

  const rows = await prisma.adminAction.findMany({
    where: {
      ...(action && { action }),
      ...(target && { targetType, targetId }),
      ...(cursor && { id: { lt: cursor } }),
    },
    select: {
      id: true,
      createdAt: true,
      adminEmail: true,
      action: true,
      targetType: true,
      targetId: true,
      targetName: true,
      metadata: true,
    },
    orderBy: { id: "desc" },
    take: PAGE_SIZE + 1,
  });

  const page = rows.slice(0, PAGE_SIZE);
  // Rows outlive their target: one query per target type tells which still exist.
  const idsOf = (type: string) => [...new Set(page.filter((r) => r.targetType === type).map((r) => r.targetId))];
  const [projects, users] = await Promise.all([
    prisma.organization.findMany({ where: { id: { in: idsOf("project") } }, select: { id: true } }),
    prisma.user.findMany({ where: { id: { in: idsOf("user") } }, select: { id: true } }),
  ]);
  const existing = new Set([...projects.map((p) => `project:${p.id}`), ...users.map((u) => `user:${u.id}`)]);
  return {
    rows: page.map((r) => ({ ...r, targetExists: existing.has(`${r.targetType}:${r.targetId}`) })),
    nextCursor: rows.length > PAGE_SIZE ? page[PAGE_SIZE - 1].id : null,
  };
}
