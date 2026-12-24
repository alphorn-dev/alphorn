import { describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import {
  getPaddleEvents,
  paddleEventFilterSchema,
  paddleEventPageSchema,
  PADDLE_EVENTS_PAGE_SIZE,
} from "@/lib/admin/paddle-events";

const NOW = new Date("2026-12-14T12:00:00Z");
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);
const DAY = 24 * 60;

async function event(id: string, minutesAgo: number, fields: { processed?: boolean; error?: string } = {}) {
  await prisma.paddleEvent.create({
    data: {
      id,
      type: "subscription.updated",
      createdAt: ago(minutesAgo),
      processedAt: fields.processed ? ago(minutesAgo) : null,
      error: fields.error ?? null,
    },
  });
}

async function seed() {
  const org = await prisma.organization.create({ data: { id: "org_alpha", name: "Alpha" } });
  await event("evt_processed", 60, { processed: true });
  await event("evt_error", 120, { error: "Cannot resolve organizationId for subscription sub_1" });
  await event("evt_waiting", 10);
  await event("evt_fresh", 2);
  await event("evt_old_error", 31 * DAY, { error: "old" });
  await event("evt_gone_project", 20 * DAY, { processed: true });
  for (const [paddleEventId, organizationId] of [
    ["evt_processed", org.id],
    ["evt_gone_project", "org_deleted"],
  ]) {
    await prisma.subscriptionEvent.create({
      data: { organizationId, type: "plan_changed", occurredAt: NOW, paddleEventId },
    });
  }
  return { org };
}

const ids = (r: Awaited<ReturnType<typeof getPaddleEvents>>) => r.events.map((e) => e.id);

describe("admin paddle events", () => {
  it("parses filter and page with fallbacks", () => {
    expect(paddleEventFilterSchema.parse(undefined)).toBe("errors");
    expect(paddleEventFilterSchema.parse("nope")).toBe("errors");
    expect(paddleEventFilterSchema.parse("all")).toBe("all");
    expect(paddleEventPageSchema.parse(undefined)).toBe(1);
    expect(paddleEventPageSchema.parse("0")).toBe(1);
    expect(paddleEventPageSchema.parse("abc")).toBe(1);
    expect(paddleEventPageSchema.parse("3")).toBe(3);
  });

  it("errors: only events with an error from the last 30 days", async () => {
    await seed();
    const r = await getPaddleEvents("errors", 1, NOW);
    expect(ids(r)).toEqual(["evt_error"]);
    expect(r.events[0]).toMatchObject({ state: "error", error: "Cannot resolve organizationId for subscription sub_1" });
    expect(r.hasMore).toBe(false);
  });

  it("unprocessed: no error, processedAt null and older than 5 minutes", async () => {
    await seed();
    const r = await getPaddleEvents("unprocessed", 1, NOW);
    expect(ids(r)).toEqual(["evt_waiting"]);
    expect(r.events.map((e) => e.state)).toEqual(["unprocessed"]);
  });

  it("all: everything from the last 30 days, newest first, project resolved where linked", async () => {
    const { org } = await seed();
    const r = await getPaddleEvents("all", 1, NOW);
    expect(ids(r)).toEqual(["evt_fresh", "evt_waiting", "evt_processed", "evt_error", "evt_gone_project"]);
    const byId = Object.fromEntries(r.events.map((e) => [e.id, e]));
    expect(byId.evt_processed).toMatchObject({ state: "processed", project: { id: org.id, name: "Alpha" } });
    expect(byId.evt_gone_project).toMatchObject({ state: "processed", project: null });
    expect(byId.evt_error.project).toBeNull();
  });

  it("pages by 50", async () => {
    for (let i = 0; i < PADDLE_EVENTS_PAGE_SIZE + 5; i++) await event(`evt_${String(i).padStart(3, "0")}`, i + 1);
    const first = await getPaddleEvents("all", 1, NOW);
    const second = await getPaddleEvents("all", 2, NOW);
    expect(first.events).toHaveLength(PADDLE_EVENTS_PAGE_SIZE);
    expect(first.hasMore).toBe(true);
    expect(first.events[0].id).toBe("evt_000");
    expect(ids(second)).toEqual(["evt_050", "evt_051", "evt_052", "evt_053", "evt_054"]);
    expect(second.hasMore).toBe(false);
  });

  it("shows a clear empty result", async () => {
    expect(await getPaddleEvents("errors", 1, NOW)).toEqual({ events: [], hasMore: false });
  });
});

describe("paddleEventPageSchema", () => {
  it.each([["3", 3], ["0", 1], ["x", 1], ["9007199254740991", 1], [["2", "3"], 1], [undefined, 1]])("%j -> page %i", (input, page) => {
    expect(paddleEventPageSchema.parse(input)).toBe(page);
  });
});
