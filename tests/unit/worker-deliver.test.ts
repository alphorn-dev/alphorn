import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findDelivery: vi.fn(),
  updateDelivery: vi.fn(),
  updateManyDelivery: vi.fn(),
  findMessage: vi.fn(),
  getChannel: vi.fn(),
  notifyFailure: vi.fn(),
  loggerChild: vi.fn(),
  reserveSlot: vi.fn(),
  queueInsert: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    delivery: {
      findUnique: mocks.findDelivery,
      update: mocks.updateDelivery,
      updateMany: mocks.updateManyDelivery,
    },
    message: { findUnique: mocks.findMessage },
  },
}));

vi.mock("@/lib/rate-limit", () => ({ reserveSlot: mocks.reserveSlot }));

vi.mock("@/lib/queue", () => ({
  getQueue: async () => ({ insert: mocks.queueInsert }),
  DELIVERY_QUEUE: "delivery",
}));

vi.mock("@/channels", () => ({
  getChannel: mocks.getChannel,
}));

vi.mock("@/worker/failure-notifier", () => ({
  notifyFailure: mocks.notifyFailure,
}));

vi.mock("@/lib/logger", () => {
  const logger = {
    child: mocks.loggerChild,
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  };
  mocks.loggerChild.mockImplementation(() => logger);
  return { logger };
});

const failedAt = new Date("2026-04-08T12:00:00Z");

function makeDelivery(overrides: Record<string, unknown> = {}) {
  return {
    id: "del_1",
    channelId: "ch_1",
    messageId: "msg_1",
    attempts: 0,
    createdAt: new Date(Date.now() - 3_600_000),
    channel: {
      id: "ch_1",
      type: "slack",
      name: "Slack",
      config: { token: "x" },
      enabled: true,
      deletedAt: null,
    },
    message: {
      id: "msg_1",
      title: "Alert",
      message: "Something happened",
      priority: 5,
      tags: ["ops"],
      payload: { source: "monitor" },
    },
    ...overrides,
  };
}

describe("handleDelivery", () => {
  beforeEach(() => {
    mocks.findDelivery.mockReset();
    mocks.updateDelivery.mockReset();
    mocks.updateManyDelivery.mockReset().mockResolvedValue({ count: 1 });
    mocks.getChannel.mockReset();
    mocks.notifyFailure.mockReset();
    // The content is loaded separately; same row as in the delivery fixture.
    mocks.findMessage.mockReset().mockImplementation(async () => (await mocks.findDelivery())?.message);
    mocks.reserveSlot.mockReset().mockResolvedValue(0);
    mocks.queueInsert.mockReset().mockResolvedValue(undefined);
  });

  it("drops the job without throwing when the delivery was deleted after the claim", async () => {
    mocks.findDelivery.mockResolvedValue(null);

    const { handleDelivery } = await import("@/worker/deliver");

    await expect(handleDelivery({ deliveryId: "missing" })).resolves.toBeUndefined();
    expect(mocks.updateDelivery).not.toHaveBeenCalled();
  });

  it("drops the job without throwing when the delivery row no longer exists", async () => {
    mocks.updateManyDelivery.mockResolvedValue({ count: 0 });
    mocks.findDelivery.mockResolvedValue(null);

    const { handleDelivery } = await import("@/worker/deliver");

    await expect(handleDelivery({ deliveryId: "missing" })).resolves.toBeUndefined();
  });

  it("rethrows a database error from the rate-limit check unchanged", async () => {
    mocks.findDelivery.mockResolvedValue(makeDelivery()); // slack is rate-limited
    const dbError = new Error("connection terminated");
    mocks.reserveSlot.mockRejectedValue(dbError);

    const { handleDelivery } = await import("@/worker/deliver");

    await expect(handleDelivery({ deliveryId: "del_1" })).rejects.toBe(dbError);
    expect(mocks.queueInsert).not.toHaveBeenCalled();
  });

  it("drops the delivery without sending or alerting when the channel was disabled", async () => {
    const send = vi.fn();
    mocks.findDelivery.mockResolvedValue(
      makeDelivery({ channel: { ...makeDelivery().channel, enabled: false } })
    );
    mocks.getChannel.mockReturnValue({ configSchema: { parse: (c: unknown) => c }, send });
    mocks.updateDelivery.mockResolvedValue({});

    const { handleDelivery } = await import("@/worker/deliver");
    await handleDelivery({ deliveryId: "del_1" });

    expect(send).not.toHaveBeenCalled();
    expect(mocks.updateDelivery).toHaveBeenCalledWith({
      where: { id: "del_1" },
      data: { status: "FAILED", attempts: 5, lastError: "Channel disabled" },
    });
    expect(mocks.notifyFailure).not.toHaveBeenCalled();
  });

  it("marks the delivery failed when the channel type is unknown", async () => {
    mocks.findDelivery.mockResolvedValue(makeDelivery());
    mocks.getChannel.mockReturnValue(undefined);
    mocks.updateDelivery.mockResolvedValue({ updatedAt: failedAt });

    const { handleDelivery } = await import("@/worker/deliver");
    await handleDelivery({ deliveryId: "del_1" });

    expect(mocks.updateManyDelivery).toHaveBeenCalledWith({
      where: {
        id: "del_1",
        status: { in: ["PENDING", "FAILED", "STALE"] },
        createdAt: { gte: expect.any(Date) },
      },
      data: {
        status: "PROCESSING",
        attempts: { increment: 1 },
      },
    });
    expect(mocks.updateDelivery).toHaveBeenCalledWith({
      where: { id: "del_1" },
      data: {
        status: "FAILED",
        attempts: 5,
        lastError: "Unknown channel type: slack",
      },
    });
    expect(mocks.notifyFailure).toHaveBeenCalledWith("ch_1", failedAt);
  });

  describe("throttle", () => {
    const now = new Date("2026-04-08T12:00:00Z").getTime();
    const send = vi.fn();

    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(now);
      send.mockReset().mockResolvedValue(undefined);
      mocks.findDelivery.mockResolvedValue(makeDelivery()); // channel type "slack" is rate-limited
      mocks.getChannel.mockReturnValue({ configSchema: { parse: (c: unknown) => c }, send });
      mocks.updateDelivery.mockResolvedValue({});
    });
    afterEach(() => vi.useRealTimers());

    it("releases the claim and queues one job for the reserved slot, without loading the payload", async () => {
      mocks.reserveSlot.mockResolvedValue(now + 90_000);

      const { handleDelivery } = await import("@/worker/deliver");
      await handleDelivery({ deliveryId: "del_1", trace: ["pub_1"] });

      expect(mocks.reserveSlot).toHaveBeenCalledWith("channel-slot:ch_1", 60, 60_000, now + 23 * 3_600_000);
      expect(send).not.toHaveBeenCalled();
      expect(mocks.notifyFailure).not.toHaveBeenCalled();
      expect(mocks.findMessage).not.toHaveBeenCalled();
      // Claim released, attempt increment undone; updatedAt keeps the sweep away until the slot.
      expect(mocks.updateDelivery).toHaveBeenCalledWith({
        where: { id: "del_1" },
        data: { status: "PENDING", attempts: { decrement: 1 }, updatedAt: new Date(now + 90_000) },
      });
      expect(mocks.queueInsert).toHaveBeenCalledWith("delivery", [
        {
          data: { deliveryId: "del_1", trace: ["pub_1"], slot: now + 90_000 },
          startAfter: new Date(now + 90_000),
          group: { id: "ch_1" },
        },
      ]);
    });

    it("sends without reserving again when the job comes back for its slot", async () => {
      const { handleDelivery } = await import("@/worker/deliver");
      await handleDelivery({ deliveryId: "del_1", slot: now - 5_000 });

      expect(mocks.reserveSlot).not.toHaveBeenCalled();
      expect(send).toHaveBeenCalledTimes(1);
    });

    it("reserves a new slot when the job is long overdue", async () => {
      mocks.reserveSlot.mockResolvedValue(now + 1_000);

      const { handleDelivery } = await import("@/worker/deliver");
      await handleDelivery({ deliveryId: "del_1", slot: now - 600_000 });

      expect(mocks.reserveSlot).toHaveBeenCalledTimes(1);
      expect(send).not.toHaveBeenCalled();
    });

    it("fails visibly when no slot is free within the retry window", async () => {
      mocks.reserveSlot.mockResolvedValue(null);

      const { handleDelivery } = await import("@/worker/deliver");
      await handleDelivery({ deliveryId: "del_1" });

      expect(send).not.toHaveBeenCalled();
      expect(mocks.queueInsert).not.toHaveBeenCalled();
      expect(mocks.updateDelivery).toHaveBeenCalledWith({
        where: { id: "del_1" },
        data: { status: "FAILED", attempts: 5, lastError: expect.stringContaining("rate limit") },
      });
      expect(mocks.notifyFailure).toHaveBeenCalledTimes(1);
    });

    it("throttles Google Chat to one send per second per channel", async () => {
      mocks.findDelivery.mockResolvedValue(
        makeDelivery({ channel: { ...makeDelivery().channel, type: "google-chat" } })
      );

      const { handleDelivery } = await import("@/worker/deliver");
      await handleDelivery({ deliveryId: "del_1" });

      expect(mocks.reserveSlot).toHaveBeenCalledWith("channel-slot:ch_1", 1, 1000, expect.any(Number));
    });
  });

  describe("429 from the target", () => {
    const now = new Date("2026-04-08T12:00:00Z").getTime();
    const rateLimited = (retryAfterMs?: number) =>
      Object.assign(new Error("ntfy error 429: slow down"), { status: 429, retryAfterMs });

    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(now);
      mocks.findDelivery.mockResolvedValue(makeDelivery());
      mocks.updateDelivery.mockResolvedValue({ attempts: 5, updatedAt: failedAt });
    });
    afterEach(() => vi.useRealTimers());

    async function run(err: Error, data: object = {}, handler: object = {}) {
      const send = vi.fn().mockRejectedValue(err);
      mocks.getChannel.mockReturnValue({ configSchema: { parse: (c: unknown) => c }, send, ...handler });
      const { handleDelivery } = await import("@/worker/deliver");
      await handleDelivery({ deliveryId: "del_1", trace: ["pub_1"], ...data });
    }

    it.each([
      ["waits as long as the target asks", 40_000, 0, 40_000],
      ["waits 30 s without Retry-After", undefined, 0, 30_000],
      ["backs off when a short Retry-After keeps failing", 1_000, 5, 32_000],
      ["backs off by at most 15 minutes", undefined, 40, 900_000],
    ])("%s, without using up an attempt", async (_name, retryAfterMs, count, delayMs) => {
      await run(rateLimited(retryAfterMs), { rateLimited: count });

      expect(mocks.updateDelivery).toHaveBeenCalledTimes(1);
      expect(mocks.updateDelivery).toHaveBeenCalledWith({
        where: { id: "del_1" },
        data: {
          status: "PENDING",
          attempts: { decrement: 1 },
          updatedAt: new Date(now + delayMs),
          lastError: "ntfy error 429: slow down",
        },
      });
      expect(mocks.queueInsert).toHaveBeenCalledWith("delivery", [
        {
          data: { deliveryId: "del_1", trace: ["pub_1"], rateLimited: count + 1 },
          startAfter: new Date(now + delayMs),
          group: { id: "ch_1" },
        },
      ]);
      expect(mocks.notifyFailure).not.toHaveBeenCalled();
    });

    it.each([24 * 3_600_000, Infinity])("fails visibly when the wait (%s ms) ends after the retry window", async (ms) => {
      await run(rateLimited(ms));

      expect(mocks.queueInsert).not.toHaveBeenCalled();
      expect(mocks.updateDelivery).toHaveBeenLastCalledWith({
        where: { id: "del_1" },
        data: { status: "FAILED", attempts: 5, lastError: expect.stringMatching(/slow down.*24 hour/) },
      });
      expect(mocks.notifyFailure).toHaveBeenCalledTimes(1);
    });

    it("is not retried on an at-most-once channel", async () => {
      await run(rateLimited(1_000), {}, { atMostOnce: true });

      expect(mocks.queueInsert).not.toHaveBeenCalled();
      expect(mocks.updateDelivery).toHaveBeenLastCalledWith({
        where: { id: "del_1" },
        data: { status: "FAILED", lastError: "ntfy error 429: slow down" },
      });
    });
  });

  it("skips the delivery when the claim finds no eligible row", async () => {
    mocks.findDelivery.mockResolvedValue(makeDelivery({ status: "DELIVERED" }));
    mocks.updateManyDelivery.mockResolvedValue({ count: 0 });
    const send = vi.fn();
    mocks.getChannel.mockReturnValue({ configSchema: { parse: (c: unknown) => c }, send });

    const { handleDelivery } = await import("@/worker/deliver");
    await handleDelivery({ deliveryId: "del_1" });

    expect(send).not.toHaveBeenCalled();
    expect(mocks.updateDelivery).not.toHaveBeenCalled();
    expect(mocks.notifyFailure).not.toHaveBeenCalled();
  });

  it("claims STALE deliveries created within the last 24 hours and delivers", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-08T12:00:00Z"));
    try {
      const send = vi.fn().mockResolvedValue(undefined);
      mocks.findDelivery.mockResolvedValue(makeDelivery({ status: "STALE" }));
      mocks.getChannel.mockReturnValue({ configSchema: { parse: (c: unknown) => c }, send });
      mocks.updateDelivery.mockResolvedValue({});

      const { handleDelivery } = await import("@/worker/deliver");
      await handleDelivery({ deliveryId: "del_1" });

      expect(mocks.updateManyDelivery).toHaveBeenCalledWith({
        where: {
          id: "del_1",
          status: { in: ["PENDING", "FAILED", "STALE"] },
          createdAt: { gte: new Date("2026-04-07T12:00:00.000Z") },
        },
        data: {
          status: "PROCESSING",
          attempts: { increment: 1 },
        },
      });
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not send when the claim excludes a delivery older than 24 hours", async () => {
    // The 24h bound lives in the claim's where clause, so the DB matches no
    // row for an expired delivery and the worker skips it.
    mocks.updateManyDelivery.mockResolvedValue({ count: 0 });
    mocks.findDelivery.mockResolvedValue(makeDelivery({ status: "STALE" }));
    const send = vi.fn();
    mocks.getChannel.mockReturnValue({ configSchema: { parse: (c: unknown) => c }, send });

    const { handleDelivery } = await import("@/worker/deliver");
    await handleDelivery({ deliveryId: "del_1" });

    expect(send).not.toHaveBeenCalled();
    expect(mocks.updateDelivery).not.toHaveBeenCalled();
  });

  it("sends the notification and marks the delivery delivered", async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    mocks.findDelivery.mockResolvedValue(makeDelivery());
    mocks.getChannel.mockReturnValue({ configSchema: { parse: (c: unknown) => c }, send });
    mocks.updateDelivery.mockResolvedValue({});

    const { handleDelivery } = await import("@/worker/deliver");
    await handleDelivery({ deliveryId: "del_1" });

    expect(send).toHaveBeenCalledWith(
      { token: "x" },
      {
        title: "Alert",
        message: "Something happened",
        priority: 5,
        tags: ["ops"],
        payload: { source: "monitor" },
      },
      {
        channelId: "ch_1",
        deliveryId: "del_1",
      }
    );
    expect(mocks.updateDelivery).toHaveBeenLastCalledWith({
      where: { id: "del_1" },
      data: {
        status: "DELIVERED",
        deliveredAt: expect.any(Date),
        lastError: null,
      },
    });
  });

  it("omits undefined notification fields when priority, tags, and payload are empty", async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    mocks.findDelivery.mockResolvedValue(
      makeDelivery({
        message: {
          id: "msg_1",
          title: "Alert",
          message: "Something happened",
          priority: null,
          tags: [],
          payload: null,
        },
      })
    );
    mocks.getChannel.mockReturnValue({ configSchema: { parse: (c: unknown) => c }, send });
    mocks.updateDelivery.mockResolvedValue({});

    const { handleDelivery } = await import("@/worker/deliver");
    await handleDelivery({ deliveryId: "del_1" });

    expect(send).toHaveBeenCalledWith(
      { token: "x" },
      {
        title: "Alert",
        message: "Something happened",
        priority: undefined,
        tags: undefined,
        payload: undefined,
      },
      {
        channelId: "ch_1",
        deliveryId: "del_1",
      }
    );
  });

  it("rethrows transient failures so pg-boss can retry", async () => {
    const error = new Error("temporary failure");
    const send = vi.fn().mockRejectedValue(error);

    mocks.findDelivery.mockResolvedValue(makeDelivery({ attempts: 1 }));
    mocks.getChannel.mockReturnValue({ configSchema: { parse: (c: unknown) => c }, send });
    mocks.updateDelivery.mockResolvedValue({ attempts: 2 });

    const { handleDelivery } = await import("@/worker/deliver");

    await expect(handleDelivery({ deliveryId: "del_1" })).rejects.toThrow(
      /^Delivery failed: Error$/ // the provider message only lands in lastError
    );
    const { DeliveryRetryError } = await import("@/worker/deliver");
    await expect(handleDelivery({ deliveryId: "del_1" })).rejects.toBeInstanceOf(DeliveryRetryError);
    expect(mocks.notifyFailure).not.toHaveBeenCalled();
    expect(mocks.updateDelivery).toHaveBeenLastCalledWith({
      where: { id: "del_1" },
      data: {
        status: "FAILED",
        lastError: "temporary failure",
      },
    });
  });

  it("sends a failure notification after the final retry", async () => {
    const error = new Error("permanent failure");
    const send = vi.fn().mockRejectedValue(error);

    mocks.findDelivery.mockResolvedValue(makeDelivery({ attempts: 4 }));
    mocks.getChannel.mockReturnValue({ configSchema: { parse: (c: unknown) => c }, send });
    mocks.updateDelivery.mockResolvedValue({ attempts: 5, updatedAt: failedAt });

    const { handleDelivery } = await import("@/worker/deliver");
    await expect(
      handleDelivery({ deliveryId: "del_1" })
    ).resolves.toBeUndefined();

    expect(mocks.notifyFailure).toHaveBeenCalledWith("ch_1", failedAt);
  });

  it("does not retry permanent channel errors and notifies immediately", async () => {
    const { PermanentChannelError } = await import("@/channels/errors");
    const error = new PermanentChannelError("message too long");
    const send = vi.fn().mockRejectedValue(error);

    mocks.findDelivery.mockResolvedValue(makeDelivery({ attempts: 0 }));
    mocks.getChannel.mockReturnValue({ configSchema: { parse: (c: unknown) => c }, send });
    mocks.updateDelivery.mockResolvedValue({ attempts: 1, updatedAt: failedAt });

    const { handleDelivery } = await import("@/worker/deliver");

    await expect(
      handleDelivery({ deliveryId: "del_1" })
    ).resolves.toBeUndefined();

    expect(send).toHaveBeenCalledTimes(1);
    expect(mocks.notifyFailure).toHaveBeenCalledWith("ch_1", failedAt);
    expect(mocks.updateDelivery).toHaveBeenLastCalledWith({
      where: { id: "del_1" },
      data: {
        status: "FAILED",
        attempts: 5,
        lastError: "message too long",
      },
    });
  });

  it("treats a ZodError from the config schema as permanent and notifies without retrying", async () => {
    const { z } = await import("zod");
    const configSchema = z.object({ token: z.string() });
    const send = vi.fn();

    mocks.findDelivery.mockResolvedValue(
      makeDelivery({
        attempts: 0,
        channel: { id: "ch_1", type: "slack", name: "Slack", config: {}, enabled: true, deletedAt: null },
      })
    );
    mocks.getChannel.mockReturnValue({ configSchema, send });
    mocks.updateDelivery.mockResolvedValue({ attempts: 1, updatedAt: failedAt });

    const { handleDelivery } = await import("@/worker/deliver");

    await expect(
      handleDelivery({ deliveryId: "del_1" })
    ).resolves.toBeUndefined();

    // parse fails before send, no retry (resolves, not rejects), and notifies
    expect(send).not.toHaveBeenCalled();
    expect(mocks.notifyFailure).toHaveBeenCalledWith("ch_1", failedAt);
    expect(mocks.updateDelivery).toHaveBeenLastCalledWith({
      where: { id: "del_1" },
      data: {
        status: "FAILED",
        attempts: 5,
        lastError: expect.stringContaining("Invalid channel config"),
      },
    });
  });

  it("stores 'Unknown error' when a non-Error value is thrown", async () => {
    const send = vi.fn().mockRejectedValue("bad");

    mocks.findDelivery.mockResolvedValue(makeDelivery({ attempts: 1 }));
    mocks.getChannel.mockReturnValue({ configSchema: { parse: (c: unknown) => c }, send });
    mocks.updateDelivery.mockResolvedValue({ attempts: 2 });

    const { handleDelivery } = await import("@/worker/deliver");

    await expect(handleDelivery({ deliveryId: "del_1" })).rejects.toThrow(/^Delivery failed: /);
    expect(mocks.updateDelivery).toHaveBeenLastCalledWith({
      where: { id: "del_1" },
      data: {
        status: "FAILED",
        lastError: "Unknown error",
      },
    });
  });

  it("logs the stack of internal failures but never the provider error of external ones", async () => {
    const logger = mocks.loggerChild();
    const bug = new TypeError("cannot read properties of undefined");
    const send = vi.fn().mockRejectedValueOnce(bug);
    mocks.findDelivery.mockResolvedValue(makeDelivery({ attempts: 4 }));
    mocks.getChannel.mockReturnValue({ configSchema: { parse: (c: unknown) => c }, send });
    mocks.updateDelivery.mockResolvedValue({ attempts: 5, updatedAt: failedAt });
    vi.mocked(logger.error).mockClear();
    vi.mocked(logger.info).mockClear();

    const { handleDelivery } = await import("@/worker/deliver");
    await handleDelivery({ deliveryId: "del_1" });
    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ err: bug }), "Delivery permanently failed");

    const external = Object.assign(new Error("Slack error 500: secret body"), { status: 500 });
    send.mockRejectedValueOnce(external);
    await handleDelivery({ deliveryId: "del_1" });
    expect(logger.info).toHaveBeenCalledWith(
      expect.not.objectContaining({ err: expect.anything() }),
      "Delivery permanently failed",
    );
  });
});
