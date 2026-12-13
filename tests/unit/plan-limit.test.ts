import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const tx = {
    $executeRaw: vi.fn(),
    webhook: { count: vi.fn() },
    channel: { count: vi.fn() },
  };
  return { tx, limits: vi.fn() };
});

vi.mock("@/lib/db", () => ({
  prisma: { $transaction: (fn: (tx: unknown) => unknown) => fn(mocks.tx) },
}));
vi.mock("@/lib/billing/subscription", () => ({ getOrgLimits: mocks.limits }));

import { withinChannelLimit, withinWebhookLimit } from "@/lib/webhook-limit";
import { UserError } from "@/lib/action-result";

beforeEach(() => vi.clearAllMocks());

describe("plan limit on create", () => {
  it("refuses at the limit without running create, counting inside the locked transaction", async () => {
    mocks.limits.mockResolvedValue({ webhooks: 5, channels: 2 });
    mocks.tx.channel.count.mockResolvedValue(2);
    const create = vi.fn();

    await expect(withinChannelLimit("org_1", create)).rejects.toThrow(UserError);
    expect(create).not.toHaveBeenCalled();
    expect(mocks.tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(mocks.tx.channel.count).toHaveBeenCalledWith({
      where: { organizationId: "org_1", deletedAt: null },
    });
    expect(mocks.tx.webhook.count).not.toHaveBeenCalled();
  });

  it("creates below the limit, each kind against its own count", async () => {
    mocks.limits.mockResolvedValue({ webhooks: 5, channels: 2 });
    mocks.tx.webhook.count.mockResolvedValue(4);
    mocks.tx.channel.count.mockResolvedValue(1);

    expect(await withinWebhookLimit("org_1", async () => "w")).toBe("w");
    expect(await withinChannelLimit("org_1", async () => "c")).toBe("c");
  });

  it("skips lock and count when there is no limit (self-hosted or unlimited plan)", async () => {
    for (const limits of [null, { webhooks: null, channels: null }]) {
      mocks.limits.mockResolvedValue(limits);
      expect(await withinChannelLimit("org_1", async () => "c")).toBe("c");
    }
    expect(mocks.tx.$executeRaw).not.toHaveBeenCalled();
    expect(mocks.tx.channel.count).not.toHaveBeenCalled();
  });
});
