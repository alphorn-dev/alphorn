import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(),
  executeRaw: vi.fn(),
  deleteCounters: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    organization: { findMany: mocks.findMany },
    // Tagged template: called as (strings, orgIds, cutoff, batchSize).
    $executeRaw: mocks.executeRaw,
    usageCounter: { deleteMany: mocks.deleteCounters },
  },
}));

vi.mock("@/lib/billing/paddle", () => ({ isBillingEnabled: () => true }));

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { startRetentionSweep } from "@/worker/retention";

const DAY_MS = 24 * 60 * 60 * 1000;

function sub(overrides: Record<string, unknown>) {
  return {
    plan: "pro",
    status: "active",
    currentPeriodEnd: null,
    overrideMessageLimit: null,
    overrideWebhookLimit: null,
    overrideChannelLimit: null,
    overrideRetentionDays: null,
    purchasedPacks: 0,
    ...overrides,
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("retention sweep", () => {
  it("uses the effective plan's retention, not the raw plan", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "Date"] });
    const now = new Date("2026-06-15T12:00:00Z");
    vi.setSystemTime(now);

    mocks.findMany.mockResolvedValue([
      { id: "active-pro", subscription: sub({}) },
      { id: "paused-pro", subscription: sub({ status: "paused" }) },
      {
        id: "lapsed-pro",
        subscription: sub({ status: "cancelled", currentPeriodEnd: new Date(now.getTime() - DAY_MS) }),
      },
      { id: "override", subscription: sub({ status: "paused", overrideRetentionDays: 60 }) },
      { id: "no-sub", subscription: null },
      { id: "unlimited", subscription: sub({ overrideRetentionDays: -1 }) },
      { id: "zero", subscription: sub({ overrideRetentionDays: 0 }) },
    ]);
    mocks.executeRaw.mockResolvedValue(0);
    mocks.deleteCounters.mockResolvedValue({ count: 0 });

    startRetentionSweep();
    // The counter cleanup runs last, so every message delete has happened by then.
    await vi.waitFor(() => expect(mocks.deleteCounters).toHaveBeenCalled());
    expect(mocks.executeRaw).toHaveBeenCalledTimes(3);

    const byDays = new Map<number, string[]>();
    for (const [, orgIds, cutoff] of mocks.executeRaw.mock.calls as [unknown, string[], Date][]) {
      const days = Math.round((now.getTime() - cutoff.getTime()) / DAY_MS);
      byDays.set(days, orgIds);
    }
    expect(byDays.get(30)).toEqual(["active-pro"]);
    expect(byDays.get(7)).toEqual(["paused-pro", "lapsed-pro", "no-sub"]);
    expect(byDays.get(60)).toEqual(["override"]);
    // -1 and 0 mean keep forever: never part of any delete.
    const swept = (mocks.executeRaw.mock.calls as [unknown, string[]][]).flatMap(([, ids]) => ids);
    expect(swept).not.toContain("unlimited");
    expect(swept).not.toContain("zero");
  });
});
