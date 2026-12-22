import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    delivery: { findFirst: vi.fn(), findMany: vi.fn(), updateManyAndReturn: vi.fn() },
    message: { findMany: vi.fn(async () => []), count: vi.fn(async () => 0) },
  },
  send: vi.fn(),
}));

vi.mock("@/lib/rate-limit", () => ({ enforceRateLimit: vi.fn(), RateLimitError: class extends Error {} }));
vi.mock("@/lib/db", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/auth/server", () => {
  const session = { user: { id: "u1" }, session: { activeOrganizationId: "org1" } };
  return {
    requireSession: vi.fn(async () => session),
    requireOrgSession: vi.fn(async () => ({ session, orgId: "org1" })),
    requireAdminOrOwner: vi.fn(async () => ({ session, orgId: "org1" })),
  };
});
vi.mock("@/lib/queue", () => ({ DELIVERY_QUEUE: "delivery", getQueue: async () => ({ send: mocks.send }) }));
vi.mock("@/lib/delivery", () => ({ persistMessageAndEnqueueDeliveries: vi.fn() }));
vi.mock("@/lib/billing/subscription", () => ({
  checkMessageQuotaForSubscription: vi.fn(),
  getOrCreateSubscription: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import {
  getMessageById,
  getMessageDeliveries,
  getMessagesForOrg,
  resendDelivery,
  resendFailedDeliveries,
  sendTestMessage,
} from "@/app/(dashboard)/messages/actions";

const badIds = [{ not: "" }, undefined, ""] as unknown as string[];

beforeEach(() => vi.clearAllMocks());

describe("resend actions", () => {
  it.each(badIds)("reject id %j before any query", async (id) => {
    expect(await resendDelivery(id)).toMatchObject({ ok: false });
    expect(await resendFailedDeliveries(id)).toMatchObject({ ok: false });
    await expect(getMessageDeliveries(id)).rejects.toThrow();
    const { delivery } = mocks.prisma;
    for (const fn of [delivery.findFirst, delivery.findMany, delivery.updateManyAndReturn, mocks.send]) {
      expect(fn).not.toHaveBeenCalled();
    }
  });

  it("returns 'already in progress' as a readable error", async () => {
    mocks.prisma.delivery.findFirst.mockResolvedValue({
      id: "d1",
      status: "PENDING",
      createdAt: new Date(),
      channel: { deletedAt: null },
    });
    expect(await resendDelivery("d1")).toEqual({ ok: false, error: "Delivery is already in progress" });
    expect(mocks.prisma.delivery.updateManyAndReturn).not.toHaveBeenCalled();
  });

  it("scopes the bulk re-queue to the org", async () => {
    mocks.prisma.delivery.findMany.mockResolvedValue([{ id: "d1", createdAt: new Date() }]);
    mocks.prisma.delivery.updateManyAndReturn.mockResolvedValue([{ id: "d1", channelId: "c1" }]);
    expect(await resendFailedDeliveries("m1")).toEqual({ ok: true, data: 1 });
    expect(mocks.prisma.delivery.updateManyAndReturn).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ channel: { organizationId: "org1", deletedAt: null } }) }),
    );
  });
});

it("finds no message for an id that is no UUID, without asking Postgres", async () => {
  expect(await getMessageById("not-a-uuid")).toBeNull();
});

describe("getMessagesForOrg filters", () => {
  it("keeps normal filters working", async () => {
    await getMessagesForOrg({ q: "disk", tag: "a,b", status: "FAILED", webhook: "w1,w2", channel: "c1" });
    const where = (mocks.prisma.message.count.mock.calls as unknown as [{ where: Record<string, unknown> }][])[0][0].where;
    expect(where.AND).toEqual([{ tags: { has: "a" } }, { tags: { has: "b" } }]);
    expect(where.webhookId).toEqual({ in: ["w1", "w2"] });
    expect(where.deliveries).toEqual({ some: { status: { in: ["FAILED"] }, channelId: { in: ["c1"] } } });
  });

  it.each([
    { q: "x".repeat(201) },
    { q: "a\0b" },
    { q: ["a", "b"] },
    { q: { not: "" } },
    { tag: Array.from({ length: 21 }, (_, i) => `t${i}`).join(",") },
    { channel: Array.from({ length: 101 }, (_, i) => `c${i}`).join(",") },
    { status: "BOGUS" },
    { priority: "1.5" },
    { from: "abc" },
    { from: "2026-02-30" },
    { from: "0000-01-01" },
    { to: "abc" },
    { page: ["1", "2"] },
  ])("ignores invalid %j and keeps the valid filters", async (invalid) => {
    const { filters } = await getMessagesForOrg({ webhook: "w1", ...invalid } as never);
    expect(filters).toEqual({ webhook: "w1" });
    const where = (mocks.prisma.message.count.mock.calls as unknown as [{ where: unknown }][])[0][0].where;
    expect(where).toEqual({ organizationId: "org1", webhookId: { in: ["w1"] } });
  });

  it("filters by the lowest priority and by tags with commas", async () => {
    await getMessagesForOrg({ priority: "1", tag: "a\\,b,c" });
    const where = (mocks.prisma.message.count.mock.calls as unknown as [{ where: Record<string, unknown> }][])[0][0].where;
    expect(where.priority).toEqual({ in: [1] });
    expect(where.AND).toEqual([{ tags: { has: "a,b" } }, { tags: { has: "c" } }]);
  });
});

describe("sendTestMessage", () => {
  it("returns validation errors as readable text", async () => {
    expect(await sendTestMessage("w1", "t", "")).toEqual({ ok: false, error: "Message is required" });
    expect(await sendTestMessage("w1", "x".repeat(201), "m")).toEqual({
      ok: false,
      error: "Title must be 200 characters or fewer",
    });
    expect(await sendTestMessage("w1", "t", "m", null, ["x".repeat(51)])).toEqual({
      ok: false,
      error: "Tags must be 50 characters or fewer",
    });
  });
});
