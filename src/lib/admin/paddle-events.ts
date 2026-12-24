// Paddle webhook events for the admin panel (see queries.ts for the rules: import only from
// src/app/admin/). PaddleEvent has no index besides its id; the 30-day createdAt filter scans
// it, which is fine: it holds one row per Paddle webhook.
import { z } from "zod";
import { prisma } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";

export const paddleEventFilterSchema = z.enum(["errors", "unprocessed", "all"]).catch("errors");
export type PaddleEventFilter = z.infer<typeof paddleEventFilterSchema>;
export const paddleEventPageSchema = z.coerce.number().int().min(1).max(10_000).catch(1);

const DAY_MS = 24 * 3_600_000;
const UNPROCESSED_AFTER_MS = 5 * 60_000;
export const PADDLE_EVENTS_PAGE_SIZE = 50;

export async function getPaddleEvents(show: PaddleEventFilter, page: number, now = new Date()) {
  const where: Prisma.PaddleEventWhereInput = {
    createdAt: {
      gte: new Date(now.getTime() - 30 * DAY_MS),
      ...(show === "unprocessed" && { lt: new Date(now.getTime() - UNPROCESSED_AFTER_MS) }),
    },
    ...(show === "errors" && { error: { not: null } }),
    // Without an error: a failed event belongs to "errors", so filter and state column agree.
    ...(show === "unprocessed" && { processedAt: null, error: null }),
  };
  const rows = await prisma.paddleEvent.findMany({
    where,
    select: { id: true, type: true, createdAt: true, processedAt: true, error: true },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    skip: (page - 1) * PADDLE_EVENTS_PAGE_SIZE,
    take: PADDLE_EVENTS_PAGE_SIZE + 1,
  });
  const events = rows.slice(0, PADDLE_EVENTS_PAGE_SIZE);

  // Only subscription events record their Paddle event; transactions stay without a project.
  const links = await prisma.subscriptionEvent.findMany({
    where: { paddleEventId: { in: events.map((e) => e.id) } },
    select: { paddleEventId: true, organizationId: true },
  });
  const orgs = await prisma.organization.findMany({
    where: { id: { in: [...new Set(links.map((l) => l.organizationId))] } },
    select: { id: true, name: true },
  });
  const orgById = new Map(orgs.map((o) => [o.id, o]));
  const projectByEvent = new Map(links.map((l) => [l.paddleEventId, orgById.get(l.organizationId) ?? null]));

  return {
    events: events.map((e) => ({
      ...e,
      state: e.error ? ("error" as const) : e.processedAt ? ("processed" as const) : ("unprocessed" as const),
      project: projectByEvent.get(e.id) ?? null,
    })),
    hasMore: rows.length > PADDLE_EVENTS_PAGE_SIZE,
  };
}
