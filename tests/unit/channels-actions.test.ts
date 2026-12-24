import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const model = () => ({
    findFirst: vi.fn(),
    findMany: vi.fn(),
    count: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
    deleteMany: vi.fn(),
  });
  return {
    prisma: {
      channel: model(),
      webhookChannel: model(),
      organizationSettings: { findUnique: vi.fn() },
      $transaction: vi.fn(),
    },
  };
});

vi.mock("@/lib/db", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/auth/server", () => {
  const session = { user: { id: "u1" }, session: { activeOrganizationId: "org1" } };
  return {
    requireSession: vi.fn(async () => session),
    requireOrgSession: vi.fn(async () => ({ session, orgId: "org1" })),
    requireAdminOrOwner: vi.fn(async () => ({ session, orgId: "org1" })),
  };
});
vi.mock("@/lib/audit", () => ({ recordAudit: vi.fn() }));
vi.mock("@/lib/billing/subscription", () => ({ getOrgLimits: vi.fn(async () => null) }));
vi.mock("@/lib/rate-limit", () => ({ enforceRateLimit: vi.fn(), RateLimitError: class extends Error {} }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import {
  deleteChannel,
  getChannelById,
  getSseConnectionCount,
  regenerateChannelPublicId,
  testChannel,
  testChannelConfig,
  updateChannel,
} from "@/app/(dashboard)/channels/actions";

const badIds = [{ not: "" }, undefined, ""] as unknown as string[];

function expectNoWrite() {
  const { channel, webhookChannel, $transaction } = mocks.prisma;
  for (const fn of [channel.update, channel.create, webhookChannel.deleteMany, $transaction]) {
    expect(fn).not.toHaveBeenCalled();
  }
  expect(channel.findFirst).not.toHaveBeenCalled();
}

beforeEach(() => vi.clearAllMocks());

describe("channel actions reject non-string ids", () => {
  it.each(badIds)("deleteChannel(%j)", async (id) => {
    expect(await deleteChannel(id)).toMatchObject({ ok: false });
    expectNoWrite();
  });

  it.each(badIds)("updateChannel(%j)", async (id) => {
    const result = await updateChannel(id, { name: "c", config: {}, enabled: true });
    expect(result).toMatchObject({ ok: false });
    expectNoWrite();
  });

  it.each(badIds)("testChannel / regenerateChannelPublicId(%j)", async (id) => {
    expect(await testChannel(id)).toMatchObject({ ok: false });
    expect(await regenerateChannelPublicId(id)).toMatchObject({ ok: false });
    expectNoWrite();
  });

  it.each(badIds)("getChannelById(%j) throws before querying", async (id) => {
    await expect(getChannelById(id)).rejects.toThrow();
    expectNoWrite();
  });

  it("updateChannel rejects a non-boolean enabled", async () => {
    const data = { name: "c", config: {}, enabled: "yes" } as unknown as Parameters<typeof updateChannel>[1];
    expect(await updateChannel("ch1", data)).toMatchObject({ ok: false });
    expectNoWrite();
  });
});

describe("deleteChannel", () => {
  it("scopes the link delete to the org, uses the row id and wipes the config", async () => {
    mocks.prisma.channel.findFirst.mockResolvedValue({ id: "ch1" });
    expect(await deleteChannel("ch1")).toEqual({ ok: true, data: undefined });
    expect(mocks.prisma.webhookChannel.deleteMany).toHaveBeenCalledWith({
      where: { channelId: "ch1", channel: { organizationId: "org1" } },
    });
    expect(mocks.prisma.channel.update).toHaveBeenCalledWith({
      where: { id: "ch1" },
      data: expect.objectContaining({ config: {}, enabled: false }),
    });
  });

  it("returns not found as a readable error", async () => {
    mocks.prisma.channel.findFirst.mockResolvedValue(null);
    expect(await deleteChannel("ch1")).toEqual({ ok: false, error: "Channel not found" });
  });
});

describe("testChannelConfig", () => {
  it("returns the provider's error instead of throwing", async () => {
    const fetchMock = vi.fn(async () => new Response("invalid_token", { status: 403 }));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("BETTER_AUTH_URL", "https://app.example.com");
    vi.stubEnv("BETTER_AUTH_SECRET", "test-secret-test-secret-test-secret");
    try {
      const result = await testChannelConfig({
        type: "slack",
        config: { webhookUrl: "https://hooks.slack.com/services/T/B/X" },
      });
      expect(result).toMatchObject({ ok: false, error: expect.stringContaining("invalid_token") });
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });
});

describe("getSseConnectionCount", () => {
  const stubServer = (respond: () => Promise<Response>) => {
    vi.stubEnv("SSE_MODE", "standalone");
    vi.stubEnv("SSE_SERVER_URL", "http://sse:4000");
    vi.stubEnv("SSE_INTERNAL_SECRET", "s3cret");
    const fetchMock = vi.fn(respond);
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  };

  beforeEach(() => mocks.prisma.channel.findFirst.mockResolvedValue({ id: "ch1", publicId: "pub" }));
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("asks the standalone SSE server", async () => {
    const fetchMock = stubServer(async () => Response.json({ count: 3 }));
    expect(await getSseConnectionCount("ch1")).toEqual({ count: 3, thisInstanceOnly: false });
    expect(fetchMock).toHaveBeenCalledWith(
      "http://sse:4000/connections/pub",
      expect.objectContaining({ headers: { Authorization: "Bearer s3cret" } }),
    );
  });

  it("returns null instead of a wrong 0 when the standalone server cannot be asked", async () => {
    stubServer(async () => new Response("Not found", { status: 404 }));
    expect(await getSseConnectionCount("ch1")).toBeNull();
    stubServer(async () => {
      throw new TypeError("fetch failed");
    });
    expect(await getSseConnectionCount("ch1")).toBeNull();
    vi.stubEnv("SSE_SERVER_URL", "");
    expect(await getSseConnectionCount("ch1")).toBeNull();
  });

  it("marks the in-process count as this instance's", async () => {
    vi.stubEnv("SSE_MODE", "");
    expect(await getSseConnectionCount("ch1")).toEqual({ count: 0, thisInstanceOnly: true });
  });
});
