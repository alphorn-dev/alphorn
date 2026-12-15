import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const fn = () => vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => undefined);
  return {
    webhook: { findFirst: fn(), count: fn(), create: fn(), update: fn() },
    webhookChannel: { findMany: fn(), deleteMany: fn(), create: fn(), update: fn() },
    githubInstallation: { deleteMany: fn(), updateMany: fn() },
    channel: { count: fn() },
    $transaction: fn(),
  };
});

vi.mock("@/lib/db", () => ({ prisma: mocks }));
vi.mock("@/lib/auth/server", () => ({
  requireAdminOrOwner: async () => ({ orgId: "org_1", session: { user: { id: "u_1" } } }),
  requireOrgSession: async () => ({ orgId: "org_1" }),
  requireSession: async () => ({ session: { activeOrganizationId: "org_1" } }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/audit", () => ({ recordAudit: async () => {} }));
vi.mock("@/lib/billing/subscription", () => ({ getOrgLimits: async () => null }));

import {
  createWebhook,
  deleteWebhook,
  getWebhookById,
  regenerateApiKey,
  regeneratePublicId,
  toggleWebhookChannel,
  updateGithubEvents,
  updateWebhook,
  updateWebhookChannels,
  updateWebhookRequireAuth,
} from "@/app/(dashboard)/webhooks/actions";

const writes = [
  mocks.webhook.create,
  mocks.webhook.update,
  mocks.webhookChannel.deleteMany,
  mocks.webhookChannel.create,
  mocks.webhookChannel.update,
  mocks.githubInstallation.deleteMany,
  mocks.githubInstallation.updateMany,
  mocks.$transaction,
];

const badIds: unknown[] = [{ not: "" }, undefined, {}, { in: ["a", "b"] }];
const updateData = { name: "w", enabled: true, requireAuth: true, extractMode: "auto" as const, channelIds: [] };

const mutations: Record<string, (id: never) => Promise<{ ok: boolean }>> = {
  updateWebhookChannels: (id) => updateWebhookChannels(id, { channelIds: [] }),
  updateWebhook: (id) => updateWebhook(id, updateData),
  deleteWebhook: (id) => deleteWebhook(id),
  regenerateApiKey: (id) => regenerateApiKey(id),
  updateWebhookRequireAuth: (id) => updateWebhookRequireAuth(id, true),
  toggleWebhookChannel: (id) => toggleWebhookChannel(id, "ch_1", true),
  regeneratePublicId: (id) => regeneratePublicId(id),
  updateGithubEvents: (id) => updateGithubEvents(id, []),
};

beforeEach(() => {
  vi.clearAllMocks();
  // Any lookup would match one of the caller's own webhooks.
  mocks.webhook.findFirst.mockResolvedValue({ id: "wh_own", enabled: true });
  mocks.webhookChannel.findMany.mockResolvedValue([]);
});

describe("webhook actions reject non-string ids", () => {
  for (const [name, call] of Object.entries(mutations)) {
    it.each(badIds.map((id) => [JSON.stringify(id) ?? "undefined", id]))(`${name} with %s`, async (_label, id) => {
      const result = await call(id as never);
      expect(result.ok).toBe(false);
      for (const write of writes) expect(write).not.toHaveBeenCalled();
    });
  }

  it("rejects a non-string channel id and a non-boolean flag", async () => {
    expect((await toggleWebhookChannel("wh_own", { not: "" } as never, true)).ok).toBe(false);
    expect((await toggleWebhookChannel("wh_own", "ch_1", "yes" as never)).ok).toBe(false);
    expect((await updateWebhookRequireAuth("wh_own", {} as never)).ok).toBe(false);
    for (const write of writes) expect(write).not.toHaveBeenCalled();
  });

  it("rejects malformed channel lists", async () => {
    for (const data of [{}, { channelIds: [{ not: "" }] }, { channelIds: Array(201).fill("ch") }]) {
      expect((await updateWebhookChannels("wh_own", data as never)).ok).toBe(false);
      expect((await createWebhook({ name: "w", ...data } as never)).ok).toBe(false);
    }
    for (const write of writes) expect(write).not.toHaveBeenCalled();
  });

  it("getWebhookById returns null without querying for a non-string id", async () => {
    expect(await getWebhookById({ not: "" } as never)).toBeNull();
    expect(mocks.webhook.findFirst).not.toHaveBeenCalled();
  });
});

describe("extractSource", () => {
  const stored = () => (mocks.webhook.update.mock.calls[0][0] as { data: { extractSource: unknown } }).data.extractSource;

  it("stores a known source in auto mode", async () => {
    expect((await updateWebhook("wh_own", { ...updateData, extractSource: "claude-code" })).ok).toBe(true);
    expect(stored()).toBe("claude-code");
  });

  it("clears it outside auto mode and when not given", async () => {
    await updateWebhook("wh_own", { ...updateData, extractMode: "none", extractSource: "github" });
    expect(stored()).toBeNull();
    mocks.webhook.update.mockClear();
    await updateWebhook("wh_own", updateData);
    expect(stored()).toBeNull();
  });

  it("stores it on create in auto mode only", async () => {
    const inTransaction = async (run: unknown) => (run as (tx: typeof mocks) => unknown)(mocks);
    const created = () => (mocks.webhook.create.mock.calls.at(-1)![0] as { data: { extractSource: unknown } }).data.extractSource;

    mocks.$transaction.mockImplementationOnce(inTransaction);
    mocks.webhook.create.mockResolvedValueOnce({ id: "wh_new", publicId: "pub" });
    expect((await createWebhook({ name: "w", channelIds: [], extractSource: "helius" })).ok).toBe(true);
    expect(created()).toBe("helius");

    mocks.$transaction.mockImplementationOnce(inTransaction);
    mocks.webhook.create.mockResolvedValueOnce({ id: "wh_new", publicId: "pub" });
    await createWebhook({ name: "w", channelIds: [], extractMode: "none", extractSource: "helius" });
    expect(created()).toBeNull();
  });

  it("reads a source that no longer exists as automatic detection", async () => {
    mocks.webhook.findFirst.mockResolvedValue({ id: "wh_own", extractSource: "removed-source" });
    expect((await getWebhookById("wh_own"))?.extractSource).toBeNull();
    mocks.webhook.findFirst.mockResolvedValue({ id: "wh_own", extractSource: "github" });
    expect((await getWebhookById("wh_own"))?.extractSource).toBe("github");
  });

  it("rejects an unknown source", async () => {
    expect((await updateWebhook("wh_own", { ...updateData, extractSource: "nope" })).ok).toBe(false);
    expect((await createWebhook({ name: "w", channelIds: [], extractSource: "agent-hooks" })).ok).toBe(false);
    for (const write of writes) expect(write).not.toHaveBeenCalled();
  });
});

describe("updateWebhookChannels", () => {
  it("scopes the link delete to the looked-up webhook and the caller's project", async () => {
    // One stored link, so saving none is a change.
    mocks.webhookChannel.findMany.mockResolvedValueOnce([{ channelId: "ch_1", enabled: true, filter: null }]);
    const result = await updateWebhookChannels("wh_own", { channelIds: [] });
    expect(result).toEqual({ ok: true, data: undefined });
    expect(mocks.webhookChannel.deleteMany).toHaveBeenCalledWith({
      where: { webhookId: "wh_own", webhook: { organizationId: "org_1" } },
    });
  });

  it("returns 'Webhook not found' instead of throwing", async () => {
    mocks.webhook.findFirst.mockResolvedValue(null);
    expect(await updateWebhookChannels("wh_other", { channelIds: [] })).toEqual({
      ok: false,
      error: "Webhook not found",
    });
  });
});
