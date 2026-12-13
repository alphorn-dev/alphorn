import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    delivery: { findFirst: vi.fn(), findMany: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    message: { findMany: vi.fn(async () => []), count: vi.fn(async () => 0) },
  },
  send: vi.fn(),
}));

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
  getMessageDeliveries,
  getMessagesForOrg,
  resendDelivery,
  resendFailedDeliveries,
} from "@/app/(dashboard)/messages/actions";

const badIds = [{ not: "" }, undefined, ""] as unknown as string[];

beforeEach(() => vi.clearAllMocks());

describe("resend actions", () => {
  it.each(badIds)("reject id %j before any query", async (id) => {
    expect(await resendDelivery(id)).toMatchObject({ ok: false });
    expect(await resendFailedDeliveries(id)).toMatchObject({ ok: false });
    await expect(getMessageDeliveries(id)).rejects.toThrow();
    const { delivery } = mocks.prisma;
    for (const fn of [delivery.findFirst, delivery.findMany, delivery.update, delivery.updateMany, mocks.send]) {
      expect(fn).not.toHaveBeenCalled();
    }
  });

  it("returns 'already in progress' as a readable error", async () => {
    mocks.prisma.delivery.findFirst.mockResolvedValue({ id: "d1", status: "PENDING", createdAt: new Date() });
    expect(await resendDelivery("d1")).toEqual({ ok: false, error: "Delivery is already in progress" });
    expect(mocks.prisma.delivery.update).not.toHaveBeenCalled();
  });

  it("scopes the bulk re-queue to the org", async () => {
    mocks.prisma.delivery.findMany.mockResolvedValue([{ id: "d1", createdAt: new Date() }]);
    expect(await resendFailedDeliveries("m1")).toEqual({ ok: true, data: 1 });
    expect(mocks.prisma.delivery.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ channel: { organizationId: "org1" } }) }),
    );
  });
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
    { tag: Array.from({ length: 21 }, (_, i) => `t${i}`).join(",") },
    { channel: Array.from({ length: 101 }, (_, i) => `c${i}`).join(",") },
    { status: "BOGUS" },
    { q: { not: "" } },
  ])("rejects %j before querying", async (filters) => {
    await expect(getMessagesForOrg(filters as never)).rejects.toThrow();
    expect(mocks.prisma.message.findMany).not.toHaveBeenCalled();
  });
});
