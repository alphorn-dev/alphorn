import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(),
  updateManyAndReturn: vi.fn(),
  getQueue: vi.fn(),
  findChannels: vi.fn(),
  notifyFailure: vi.fn(),
  loggerChild: vi.fn(),
  loggerInfo: vi.fn(),
  loggerWarn: vi.fn(),
  loggerError: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    delivery: {
      findMany: mocks.findMany,
      updateManyAndReturn: mocks.updateManyAndReturn,
    },
    channel: { findMany: mocks.findChannels },
  },
}));

vi.mock("@/lib/queue", () => ({
  DELIVERY_QUEUE: "delivery",
  getQueue: mocks.getQueue,
}));

vi.mock("@/worker/deliver", () => ({
  MAX_DELIVERY_AGE_MS: 24 * 60 * 60 * 1000,
  MAX_RETRIES: 5,
}));

vi.mock("@/worker/failure-notifier", () => ({ notifyFailure: mocks.notifyFailure }));

vi.mock("@/lib/logger", () => {
  const logger = {
    child: mocks.loggerChild,
    info: mocks.loggerInfo,
    warn: mocks.loggerWarn,
    error: mocks.loggerError,
    debug: vi.fn(),
  };
  mocks.loggerChild.mockImplementation(() => logger);
  return { logger };
});

describe("startSweep", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-08T12:00:00Z"));
    mocks.findMany.mockReset();
    mocks.updateManyAndReturn.mockReset().mockResolvedValue([]);
    mocks.findChannels.mockReset().mockResolvedValue([]);
    mocks.notifyFailure.mockReset();
    mocks.getQueue.mockReset();
    mocks.loggerInfo.mockReset();
    mocks.loggerWarn.mockReset();
    mocks.loggerError.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const claimSelect = {
    id: true,
    createdAt: true,
    attempts: true,
    channelId: true,
    channel: { select: { type: true } },
    message: { select: { webhook: { select: { publicId: true } } } },
  };
  const row = (id: string, createdAt = "2026-04-08T11:00:00Z", type = "slack", attempts = 1) => ({
    id,
    createdAt: new Date(createdAt),
    attempts,
    channelId: `ch_${id}`,
    channel: { type },
    message: { webhook: { publicId: `pub_${id}` } },
  });

  it("marks stale deliveries and re-enqueues orphaned ones it claimed", async () => {
    const insert = vi.fn().mockResolvedValue(undefined);
    mocks.findMany
      .mockResolvedValueOnce([{ id: "s1" }, { id: "s2" }]) // never picked up
      .mockResolvedValueOnce([{ id: "a" }, { id: "b" }]) // orphaned candidates
      .mockResolvedValue([]); // stuck PROCESSING, lost FAILED, expired
    // Another instance claimed "b" first: only "a" comes back.
    mocks.updateManyAndReturn
      .mockResolvedValueOnce([{ channelId: "ch_s" }, { channelId: "ch_s" }])
      .mockResolvedValueOnce([row("a")]);
    mocks.getQueue.mockResolvedValue({ insert });

    const { startSweep } = await import("@/worker/sweep");
    startSweep();

    await vi.advanceTimersByTimeAsync(60_000);

    expect(mocks.updateManyAndReturn).toHaveBeenCalledWith({
      where: {
        status: "PENDING",
        attempts: 0,
        createdAt: { lt: new Date("2026-04-08T11:56:00.000Z") },
        updatedAt: { lt: new Date("2026-04-08T11:56:00.000Z") }, // not while waiting for its slot
        id: { in: ["s1", "s2"] },
      },
      data: {
        status: "STALE",
        lastError: "Delivery was never picked up by a worker",
      },
      select: { channelId: true },
    });
    // Rows already attempted (resends, throttled retries) get the 2-minute pickup; fresh
    // rows may just be queued behind a backlog and wait for the 15-minute pace.
    const where = {
      status: { in: ["PENDING", "STALE"] },
      createdAt: { gte: new Date("2026-04-07T12:01:00.000Z") },
      OR: [
        { attempts: { gt: 0 }, lastError: null, updatedAt: { lt: new Date("2026-04-08T11:59:00.000Z") } },
        { updatedAt: { lt: new Date("2026-04-08T11:46:00.000Z") } },
      ],
    };
    expect(mocks.findMany).toHaveBeenCalledWith({ where, select: { id: true }, orderBy: { createdAt: "asc" }, take: 500 });
    // The claim repeats the filter and makes it false, so neither the next tick
    // nor another instance re-enqueues the same rows.
    expect(mocks.updateManyAndReturn).toHaveBeenCalledWith({
      where: { ...where, id: { in: ["a", "b"] } },
      data: { lastError: "Re-enqueued by sweep", updatedAt: new Date("2026-04-08T12:01:00.000Z") },
      select: claimSelect,
    });
    expect(insert).toHaveBeenCalledWith("delivery", [{ data: { deliveryId: "a", trace: ["pub_a"] }, group: { id: "ch_a" } }]);
  });

  it("recovers stuck PROCESSING deliveries and re-enqueues only recent ones with attempts left", async () => {
    const insert = vi.fn().mockResolvedValue(undefined);
    mocks.findMany
      .mockResolvedValueOnce([]) // never picked up
      .mockResolvedValueOnce([]) // orphaned
      .mockResolvedValueOnce([{ id: "old" }, { id: "spent" }, { id: "new" }]) // stuck PROCESSING
      .mockResolvedValue([]); // lost FAILED, past the window, expired
    mocks.updateManyAndReturn.mockResolvedValueOnce([row("old", "2026-04-06T12:00:00Z"), row("spent", undefined, "slack", 5), row("new")]);
    mocks.getQueue.mockResolvedValue({ insert });

    const { startSweep } = await import("@/worker/sweep");
    startSweep();

    await vi.advanceTimersByTimeAsync(60_000);

    const where = { status: "PROCESSING", updatedAt: { lt: new Date("2026-04-08T11:51:00.000Z") } };
    expect(mocks.findMany).toHaveBeenCalledWith({ where, select: { id: true }, orderBy: { createdAt: "asc" }, take: 500 });
    expect(mocks.updateManyAndReturn).toHaveBeenCalledWith({
      where: { ...where, id: { in: ["old", "spent", "new"] } },
      data: { status: "FAILED", lastError: "Worker crashed or job expired mid-delivery" },
      select: claimSelect,
    });
    expect(insert).toHaveBeenCalledWith("delivery", [{ data: { deliveryId: "new", trace: ["pub_new"] }, group: { id: "ch_new" } }]);
    expect(insert).toHaveBeenCalledTimes(1);
  });

  it("never re-enqueues a stuck delivery of an at-most-once channel", async () => {
    const { registerChannel } = await import("@/channels/registry");
    registerChannel({ type: "once-only", atMostOnce: true } as unknown as Parameters<typeof registerChannel>[0]);
    const insert = vi.fn().mockResolvedValue(undefined);
    mocks.findMany
      .mockResolvedValueOnce([]) // never picked up
      .mockResolvedValueOnce([]) // orphaned
      .mockResolvedValueOnce([{ id: "agent" }, { id: "chat" }]) // stuck PROCESSING
      .mockResolvedValue([]); // lost FAILED, past the window, expired
    mocks.updateManyAndReturn.mockResolvedValueOnce([row("agent", undefined, "once-only"), row("chat")]);
    mocks.getQueue.mockResolvedValue({ insert });

    const { startSweep } = await import("@/worker/sweep");
    startSweep();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(insert).toHaveBeenCalledWith("delivery", [{ data: { deliveryId: "chat", trace: ["pub_chat"] }, group: { id: "ch_chat" } }]);
    expect(insert).toHaveBeenCalledTimes(1);
  });

  it("re-enqueues lost FAILED deliveries within the retry window and holds them back", async () => {
    const insert = vi.fn().mockResolvedValue(undefined);
    mocks.findMany
      .mockResolvedValueOnce([]) // never picked up
      .mockResolvedValueOnce([]) // orphaned
      .mockResolvedValueOnce([]) // stuck PROCESSING
      .mockResolvedValueOnce([{ id: "lost" }]) // lost FAILED
      .mockResolvedValue([]); // past the window, expired
    mocks.updateManyAndReturn.mockResolvedValueOnce([row("lost")]);
    mocks.getQueue.mockResolvedValue({ insert });

    const { startSweep } = await import("@/worker/sweep");
    startSweep();

    await vi.advanceTimersByTimeAsync(60_000);

    // fresh FAILED (updatedAt too recent, still inside live-retry cadence) and
    // >24h FAILED (createdAt too old) are excluded by these bounds.
    const where = {
      status: "FAILED",
      attempts: { lt: 5 },
      updatedAt: { lt: new Date("2026-04-08T11:51:00.000Z") },
      createdAt: { gte: new Date("2026-04-07T12:01:00.000Z") },
    };
    expect(mocks.findMany).toHaveBeenCalledWith({ where, select: { id: true }, orderBy: { createdAt: "asc" }, take: 500 });
    // updatedAt bump only: lastError keeps the provider error shown in the UI.
    expect(mocks.updateManyAndReturn).toHaveBeenCalledWith({
      where: { ...where, id: { in: ["lost"] } },
      data: { updatedAt: new Date("2026-04-08T12:01:00.000Z") },
      select: claimSelect,
    });
    expect(insert).toHaveBeenCalledWith("delivery", [{ data: { deliveryId: "lost", trace: ["pub_lost"] }, group: { id: "ch_lost" } }]);
  });

  it("enqueues nothing when another instance claimed every candidate", async () => {
    mocks.findMany.mockResolvedValue([{ id: "a" }]);
    mocks.updateManyAndReturn.mockResolvedValue([]);

    const { startSweep } = await import("@/worker/sweep");
    startSweep();

    await vi.advanceTimersByTimeAsync(60_000);

    expect(mocks.updateManyAndReturn).toHaveBeenCalledTimes(6);
    expect(mocks.getQueue).not.toHaveBeenCalled();
  });

  it("expires undelivered STALE deliveries older than 24h exactly once", async () => {
    mocks.findMany.mockImplementation(async ({ where }) => (where.OR?.[0].status === "STALE" ? [{ id: "x" }] : []));

    const { startSweep } = await import("@/worker/sweep");
    startSweep();

    await vi.advanceTimersByTimeAsync(60_000);

    // the lastError guard keeps the update from rewriting the row every tick
    expect(mocks.updateManyAndReturn).toHaveBeenCalledWith({
      where: {
        OR: [{ status: "STALE", lastError: { not: "Expired: undelivered after 24 hours" } }, { status: "PENDING" }],
        // the lower bound keeps it from rereading every expired row ever
        createdAt: { gte: new Date("2026-04-05T12:01:00.000Z"), lt: new Date("2026-04-07T12:01:00.000Z") },
        id: { in: ["x"] },
      },
      data: { status: "STALE", lastError: "Expired: undelivered after 24 hours" },
      select: { channelId: true },
    });
  });

  it("marks a big backlog in batches", async () => {
    const batch = Array.from({ length: 500 }, (_, i) => ({ id: `d${i}` }));
    mocks.updateManyAndReturn.mockResolvedValue(batch.map(() => ({ channelId: "ch" })));
    mocks.findMany.mockResolvedValueOnce(batch).mockResolvedValueOnce(batch).mockResolvedValue([]);

    const { startSweep } = await import("@/worker/sweep");
    startSweep();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(mocks.updateManyAndReturn).toHaveBeenCalledTimes(2);
    expect(mocks.loggerWarn).toHaveBeenCalledWith(expect.objectContaining({ count: 1000 }), "Marked stale deliveries");
  });

  it("skips a tick while the previous sweep still runs", async () => {
    let finish!: (rows: unknown[]) => void;
    mocks.findMany.mockReturnValueOnce(new Promise((resolve) => (finish = resolve))).mockResolvedValue([]);

    const { startSweep } = await import("@/worker/sweep");
    startSweep();
    await vi.advanceTimersByTimeAsync(180_000);
    expect(mocks.findMany).toHaveBeenCalledTimes(1);

    finish([]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mocks.findMany.mock.calls.length).toBeGreaterThan(5);
  });

  it("skips queue startup when there are no orphaned deliveries", async () => {
    mocks.findMany.mockResolvedValue([]);

    const { startSweep } = await import("@/worker/sweep");
    startSweep();

    await vi.advanceTimersByTimeAsync(60_000);

    expect(mocks.getQueue).not.toHaveBeenCalled();
  });

  it("catches and logs sweep failures without throwing", async () => {
    mocks.findMany.mockRejectedValue(new Error("db issue"));

    const { startSweep } = await import("@/worker/sweep");

    expect(() => startSweep()).not.toThrow();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mocks.loggerError).toHaveBeenCalledWith(
      { err: expect.objectContaining({ message: "db issue" }) },
      "Sweep failed"
    );
  });

  it("logs non-Error failures as-is", async () => {
    mocks.findMany.mockRejectedValue("boom");

    const { startSweep } = await import("@/worker/sweep");
    startSweep();

    await vi.advanceTimersByTimeAsync(60_000);
    expect(mocks.loggerError).toHaveBeenCalledWith(
      { err: "boom" },
      "Sweep failed"
    );
  });
});
