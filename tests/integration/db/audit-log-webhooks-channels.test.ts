import { createHmac } from "crypto";
import { nanoid } from "nanoid";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db";

const SECRET = "gh_audit_webhook_secret";
process.env.GITHUB_APP_SLUG = "alphorn-test";
process.env.GITHUB_APP_CLIENT_ID = "Iv1.test";
process.env.GITHUB_APP_CLIENT_SECRET = "test_client_secret";
process.env.GITHUB_APP_WEBHOOK_SECRET = SECRET;
process.env.BETTER_AUTH_URL = "https://app.test";

const auth = vi.hoisted(() => ({ orgId: "", userId: "", refuse: false }));
vi.mock("@/lib/auth/server", async () => {
  const { UserError } = await import("@/lib/action-result");
  return {
    requireAdminOrOwner: async () => {
      if (auth.refuse) throw new UserError("Permission denied");
      return { orgId: auth.orgId, session: { user: { id: auth.userId } } };
    },
  };
});
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import * as webhookActions from "@/app/(dashboard)/webhooks/actions";
import * as channelActions from "@/app/(dashboard)/channels/actions";
import { GET as callback } from "@/app/api/github/callback/route";
import { POST as githubWebhook } from "@/app/api/github/webhook/route";
import { beginConnect } from "@/lib/github/connect";
import { githubAppConfig } from "@/lib/github/app";
import { security } from "@/lib/security";

const adminAction = vi.spyOn(security, "adminAction");

type Fx = {
  orgId: string;
  userId: string;
  webhookId: string;
  channelId: string;
  sseChannelId: string;
};
let fx: Fx;

async function seedOrg() {
  const id = `org_${nanoid(10)}`;
  await prisma.organization.create({ data: { id, name: "Audit org" } });
  return id;
}

beforeEach(async () => {
  adminAction.mockReset();
  adminAction.mockResolvedValue(undefined as never);
  auth.refuse = false;
  auth.userId = `usr_${nanoid(10)}`;
  await prisma.user.create({ data: { id: auth.userId, email: `${auth.userId}@example.com`, name: "Actor" } });
  auth.orgId = await seedOrg();
  const channel = await prisma.channel.create({
    data: {
      id: `ch_${nanoid(10)}`,
      name: "Chat",
      type: "telegram",
      config: { botToken: "old-token", chatId: "1" },
      publicId: nanoid(12),
      organizationId: auth.orgId,
    },
  });
  const sse = await prisma.channel.create({
    data: { id: `ch_${nanoid(10)}`, name: "Stream", type: "sse", config: {}, publicId: nanoid(12), organizationId: auth.orgId },
  });
  const webhook = await prisma.webhook.create({
    data: {
      id: `wh_${nanoid(10)}`,
      name: "Deploys",
      apiKeyHash: `hash_${nanoid(20)}`,
      apiKeyPrefix: "alp_test",
      publicId: nanoid(12),
      organizationId: auth.orgId,
      channels: { create: [{ channelId: channel.id }] },
    },
  });
  fx = { orgId: auth.orgId, userId: auth.userId, webhookId: webhook.id, channelId: channel.id, sseChannelId: sse.id };
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const updateData = {
  name: "Deploys",
  enabled: true,
  requireAuth: false,
  extractMode: "auto" as const,
  channelIds: [] as string[],
};

type Legacy = { action: string; severity?: "medium" | "high" };
type Row = {
  name: string;
  /** Resolves the id of the audited target once the action ran (create returns it). */
  run: (fx: Fx) => Promise<{ ok: boolean; data?: unknown }>;
  invalid?: () => Promise<{ ok: boolean }>;
  missing?: () => Promise<{ ok: boolean }>;
  action: string;
  targetType: "webhook" | "channel";
  targetId: (fx: Fx, result: { data?: unknown }) => string;
  legacy?: Legacy;
};

const wh = (f: Fx) => f.webhookId;
const ch = (f: Fx) => f.channelId;

// Every mutating export of the two modules. The equality test below fails for a new export.
const table: Row[] = [
  {
    name: "createWebhook",
    run: () => webhookActions.createWebhook({ name: "New", channelIds: [] }),
    invalid: () => webhookActions.createWebhook({ name: "", channelIds: [] }),
    action: "webhook.create",
    targetType: "webhook",
    targetId: (_f, r) => (r.data as { id: string }).id,
  },
  {
    name: "updateWebhook",
    run: (f) => webhookActions.updateWebhook(f.webhookId, { ...updateData, name: "Renamed" }),
    invalid: () => webhookActions.updateWebhook("", updateData),
    missing: () => webhookActions.updateWebhook("wh_missing", updateData),
    action: "webhook.update",
    targetType: "webhook",
    targetId: wh,
  },
  {
    name: "deleteWebhook",
    run: (f) => webhookActions.deleteWebhook(f.webhookId),
    invalid: () => webhookActions.deleteWebhook(""),
    missing: () => webhookActions.deleteWebhook("wh_missing"),
    action: "webhook.delete",
    targetType: "webhook",
    targetId: wh,
    legacy: { action: "webhook.delete" },
  },
  {
    name: "regenerateApiKey",
    run: (f) => webhookActions.regenerateApiKey(f.webhookId),
    invalid: () => webhookActions.regenerateApiKey(""),
    missing: () => webhookActions.regenerateApiKey("wh_missing"),
    action: "webhook.api_key.regenerate",
    targetType: "webhook",
    targetId: wh,
    legacy: { action: "webhook.api_key.regenerate" },
  },
  {
    name: "updateWebhookRequireAuth (enable)",
    run: (f) => webhookActions.updateWebhookRequireAuth(f.webhookId, true),
    invalid: () => webhookActions.updateWebhookRequireAuth("", true),
    missing: () => webhookActions.updateWebhookRequireAuth("wh_missing", true),
    action: "webhook.require_auth.update",
    targetType: "webhook",
    targetId: wh,
    legacy: { action: "webhook.require_auth.enable", severity: "medium" },
  },
  {
    name: "updateWebhookRequireAuth (disable)",
    run: async (f) => {
      await prisma.webhook.update({ where: { id: f.webhookId }, data: { requireAuth: true } });
      return webhookActions.updateWebhookRequireAuth(f.webhookId, false);
    },
    action: "webhook.require_auth.update",
    targetType: "webhook",
    targetId: wh,
    legacy: { action: "webhook.require_auth.disable", severity: "high" },
  },
  {
    name: "updateWebhookChannels",
    run: (f) => webhookActions.updateWebhookChannels(f.webhookId, { channelIds: [f.channelId, f.sseChannelId] }),
    invalid: () => webhookActions.updateWebhookChannels("", { channelIds: [] }),
    missing: () => webhookActions.updateWebhookChannels("wh_missing", { channelIds: [] }),
    action: "webhook.channels.update",
    targetType: "webhook",
    targetId: wh,
  },
  {
    name: "toggleWebhookChannel",
    run: (f) => webhookActions.toggleWebhookChannel(f.webhookId, f.channelId, false),
    invalid: () => webhookActions.toggleWebhookChannel("", "", false),
    missing: () => webhookActions.toggleWebhookChannel("wh_missing", "ch_missing", false),
    action: "webhook.channel.toggle",
    targetType: "webhook",
    targetId: wh,
  },
  {
    name: "regeneratePublicId",
    run: (f) => webhookActions.regeneratePublicId(f.webhookId),
    invalid: () => webhookActions.regeneratePublicId(""),
    missing: () => webhookActions.regeneratePublicId("wh_missing"),
    action: "webhook.public_id.regenerate",
    targetType: "webhook",
    targetId: wh,
    legacy: { action: "webhook.public_id.regenerate" },
  },
  {
    name: "updateGithubEvents",
    run: async (f) => {
      await prisma.githubInstallation.create({
        data: { id: `ghi_${nanoid(10)}`, installationId: BigInt(1), events: [], webhookId: f.webhookId, organizationId: f.orgId },
      });
      return webhookActions.updateGithubEvents(f.webhookId, ["pull_request"]);
    },
    invalid: () => webhookActions.updateGithubEvents("", []),
    missing: () => webhookActions.updateGithubEvents("wh_missing", []),
    action: "webhook.github_events.update",
    targetType: "webhook",
    targetId: wh,
  },
  {
    name: "createChannel",
    run: () =>
      channelActions.createChannel({ name: "New chat", type: "telegram", config: { botToken: "t", chatId: "1" } }),
    invalid: () => channelActions.createChannel({ name: "", type: "telegram", config: {} }),
    action: "channel.create",
    targetType: "channel",
    // createChannel returns no id: the only channel that is not part of the fixtures
    targetId: () => "",
  },
  {
    name: "updateChannel",
    run: (f) =>
      channelActions.updateChannel(f.channelId, { name: "Chat 2", config: { botToken: "t", chatId: "1" }, enabled: true }),
    invalid: () => channelActions.updateChannel("", { name: "x", config: {}, enabled: true }),
    missing: () => channelActions.updateChannel("ch_missing", { name: "x", config: {}, enabled: true }),
    action: "channel.update",
    targetType: "channel",
    targetId: ch,
  },
  {
    name: "deleteChannel",
    run: (f) => channelActions.deleteChannel(f.channelId),
    invalid: () => channelActions.deleteChannel(""),
    missing: () => channelActions.deleteChannel("ch_missing"),
    action: "channel.delete",
    targetType: "channel",
    targetId: ch,
    legacy: { action: "channel.delete" },
  },
  {
    name: "regenerateChannelPublicId",
    run: (f) => channelActions.regenerateChannelPublicId(f.sseChannelId),
    invalid: () => channelActions.regenerateChannelPublicId(""),
    missing: () => channelActions.regenerateChannelPublicId("ch_missing"),
    action: "channel.public_id.regenerate",
    targetType: "channel",
    targetId: (f) => f.sseChannelId,
    legacy: { action: "channel.public_id.regenerate" },
  },
];

// Exports that never write: reads and test sends.
const READ_ONLY = {
  webhooks: ["getWebhooksForOrg", "getWebhookById"],
  channels: [
    "getChannelsForOrg",
    "getChannelDeliveryStats",
    "getChannelSummary",
    "getChannelById",
    "testChannelConfig",
    "testChannel",
    "getSseConnectionCount",
  ],
};

const auditCount = () => prisma.auditLog.count();

describe("export inventory", () => {
  const audited = (prefix: string) =>
    table
      .map((r) => r.name.replace(/ \(.*\)$/, ""))
      .filter((n) => (prefix === "webhooks" ? n in webhookActions : n in channelActions));

  it("lists every export of webhooks/actions.ts as mutating or read-only", () => {
    expect([...new Set(audited("webhooks")), ...READ_ONLY.webhooks].sort()).toEqual(
      Object.keys(webhookActions).sort(),
    );
  });

  it("lists every export of channels/actions.ts as mutating or read-only", () => {
    expect([...new Set(audited("channels")), ...READ_ONLY.channels].sort()).toEqual(
      Object.keys(channelActions).sort(),
    );
  });
});

describe.each(table)("$name", (row) => {
  it("writes exactly one audit row", async () => {
    const result = await row.run(fx);
    expect(result.ok).toBe(true);

    const rows = await prisma.auditLog.findMany();
    expect(rows).toHaveLength(1);
    const [entry] = rows;
    expect(entry).toMatchObject({
      organizationId: fx.orgId,
      actorType: "user",
      actorUserId: fx.userId,
      action: row.action,
      targetType: row.targetType,
    });
    if (row.name === "createChannel") {
      const created = await prisma.channel.findFirstOrThrow({ where: { name: "New chat" } });
      expect(entry.targetId).toBe(created.id);
    } else {
      expect(entry.targetId).toBe(row.targetId(fx, result));
    }
  });

  it("forwards the same event to Pulseward as before", async () => {
    const result = await row.run(fx);
    expect(result.ok).toBe(true);
    expect(adminAction).toHaveBeenCalledOnce();
    const sent = adminAction.mock.calls[0][0] as Record<string, unknown>;
    const entry = await prisma.auditLog.findFirstOrThrow();
    expect(sent).toMatchObject({
      userId: fx.userId,
      action: row.legacy?.action ?? row.action,
      target: `${row.targetType}:${entry.targetId}`,
    });
    expect(sent.severity).toBe(row.legacy?.severity);
    expect(JSON.stringify(sent)).not.toContain("metadata");
    expect(entry.targetName).toBeTruthy();
  });

  it("writes no row when the permission check refuses", async () => {
    auth.refuse = true;
    const result = await row.run(fx);
    expect(result.ok).toBe(false);
    expect(await auditCount()).toBe(0);
    expect(adminAction).not.toHaveBeenCalled();
  });

  if (row.invalid) {
    it("writes no row for invalid input", async () => {
      expect((await row.invalid!()).ok).toBe(false);
      expect(await auditCount()).toBe(0);
    });
  }

  if (row.missing) {
    it("writes no row when the target does not exist", async () => {
      expect((await row.missing!()).ok).toBe(false);
      expect(await auditCount()).toBe(0);
    });
  }
});

describe("metadata", () => {
  it("updateChannel with a changed secret stores only the changed field names", async () => {
    const res = await channelActions.updateChannel(fx.channelId, {
      name: "Chat",
      config: { botToken: "new-secret-token-xyz", chatId: "1" },
      enabled: true,
    });
    expect(res.ok).toBe(true);
    const row = await prisma.auditLog.findFirstOrThrow();
    const meta = row.metadata as { changed: string[] };
    expect(Object.keys(meta)).toEqual(["changed"]);
    expect(meta.changed).toContain("config");
    const serialized = JSON.stringify(row);
    expect(serialized).not.toContain("new-secret-token-xyz");
    expect(serialized).not.toContain("old-token");
  });

  it("updateChannel without a config change does not list config", async () => {
    await channelActions.updateChannel(fx.channelId, {
      name: "Renamed",
      config: { botToken: "old-token", chatId: "1" },
      enabled: true,
    });
    const row = await prisma.auditLog.findFirstOrThrow();
    expect((row.metadata as { changed: string[] }).changed).toEqual(["name"]);
  });

  it("updateChannel without any change writes no row", async () => {
    const res = await channelActions.updateChannel(fx.channelId, {
      name: "Renamed",
      config: { botToken: "old-token", chatId: "1" },
      enabled: true,
    });
    expect(res.ok).toBe(true);
    await prisma.auditLog.deleteMany();
    await channelActions.updateChannel(fx.channelId, {
      name: "Renamed",
      config: { botToken: "old-token", chatId: "1" },
      enabled: true,
    });
    expect(await prisma.auditLog.count()).toBe(0);
  });

  it("a webhook call that changes nothing writes no row", async () => {
    await prisma.githubInstallation.create({
      data: { id: `ghi_${nanoid(10)}`, installationId: BigInt(1), events: ["pull_request"], webhookId: fx.webhookId, organizationId: fx.orgId },
    });
    for (const result of [
      await webhookActions.updateWebhookRequireAuth(fx.webhookId, false),
      await webhookActions.updateWebhookChannels(fx.webhookId, { channelIds: [fx.channelId] }),
      await webhookActions.toggleWebhookChannel(fx.webhookId, fx.channelId, true),
      await webhookActions.updateGithubEvents(fx.webhookId, ["pull_request"]),
    ]) {
      expect(result.ok).toBe(true);
    }
    expect(await prisma.auditLog.count()).toBe(0);
  });

  it("updateWebhook lists a filter-only change as 'filters', never the filter itself", async () => {
    const filter = { groups: [{ conditions: [{ field: "title" as const, operator: "contains" as const, value: "secret-filter-text" }] }] };
    const save = (f: typeof filter | null) =>
      webhookActions.updateWebhook(fx.webhookId, {
        ...updateData,
        channelIds: [fx.channelId],
        channelFilters: { [fx.channelId]: f },
      });
    const changed = async () =>
      ((await prisma.auditLog.findFirstOrThrow({ orderBy: { id: "desc" } })).metadata as { changed: string[] }).changed;

    expect((await save(filter)).ok).toBe(true);
    expect(await changed()).toEqual(["filters"]);
    expect(JSON.stringify(await prisma.auditLog.findMany())).not.toContain("secret-filter-text");

    // Same filter again: nothing changed, so no row.
    expect((await save(filter)).ok).toBe(true);
    expect(await prisma.auditLog.count()).toBe(1);

    expect((await save(null)).ok).toBe(true);
    expect(await changed()).toEqual(["filters"]);
  });

  it("deleteWebhook that also unlinks GitHub writes only webhook.delete", async () => {
    await prisma.githubInstallation.create({
      data: { id: `ghi_${nanoid(10)}`, installationId: BigInt(2), events: [], webhookId: fx.webhookId, organizationId: fx.orgId },
    });
    expect((await webhookActions.deleteWebhook(fx.webhookId)).ok).toBe(true);
    expect((await prisma.auditLog.findMany()).map((r) => r.action)).toEqual(["webhook.delete"]);
  });
});

// --- GitHub routes ---

function stubGithub() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input));
      if (url.href === "https://github.com/login/oauth/access_token") return Response.json({ access_token: "gho_test" });
      if (url.pathname === "/user/installations") {
        return Response.json({
          total_count: 1,
          installations: [{ id: 4711, account: { id: 1, login: "hans", type: "User" } }],
        });
      }
      if (url.pathname === "/user") return Response.json({ id: 1, login: "hans" });
      throw new Error(`unexpected fetch ${url}`);
    }),
  );
}

function connect(headers: Record<string, string> = {}) {
  const { url, cookie } = beginConnect(githubAppConfig()!, "4711", auth.orgId);
  const nonce = new URL(url).searchParams.get("state")!;
  return callback(
    new NextRequest(`https://app.test/api/github/callback?code=abc&state=${encodeURIComponent(nonce)}`, {
      headers: { cookie: `${cookie.name}=${encodeURIComponent(cookie.value)}`, ...headers },
    }),
  );
}

function deliver(event: string, body: object) {
  const raw = JSON.stringify(body);
  return githubWebhook(
    new Request("https://app.test/api/github/webhook", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-github-event": event,
        "x-hub-signature-256": `sha256=${createHmac("sha256", SECRET).update(raw).digest("hex")}`,
      },
      body: raw,
    }),
  );
}

describe("GitHub routes", () => {
  it("connect writes one github.connect row (no webhook.create) with the request's IP", async () => {
    stubGithub();
    const res = await connect({ "x-forwarded-for": "203.0.113.7" });
    expect(res.headers.get("location")).toContain("?github=connected");

    const link = await prisma.githubInstallation.findFirstOrThrow({ where: { organizationId: fx.orgId } });
    const rows = await prisma.auditLog.findMany({ where: { organizationId: fx.orgId } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actorType: "user",
      actorUserId: fx.userId,
      action: "github.connect",
      targetType: "webhook",
      targetId: link.webhookId,
      ip: "203.0.113.7",
    });
    expect(adminAction).toHaveBeenCalledWith(
      expect.objectContaining({ userId: fx.userId, action: "github.connect", ip: "203.0.113.7" }),
    );
  });

  it("a refused connect writes no row", async () => {
    stubGithub();
    auth.refuse = true;
    const res = await connect();
    expect(new URL(res.headers.get("location")!).searchParams.get("github_error")).toBe("permission");
    expect(await auditCount()).toBe(0);
  });

  it("a connect that is rejected by GitHub writes no row", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: "bad_verification_code" })));
    const res = await connect();
    expect(new URL(res.headers.get("location")!).searchParams.get("github_error")).toBe("oauth");
    expect(await auditCount()).toBe(0);
  });

  it("installation.deleted writes one github.disconnect row per linked org, actor GitHub", async () => {
    const otherOrg = await seedOrg();
    const other = await prisma.webhook.create({
      data: {
        id: `wh_${nanoid(10)}`,
        name: "Other",
        apiKeyHash: `hash_${nanoid(20)}`,
        apiKeyPrefix: "alp_test",
        publicId: nanoid(12),
        organizationId: otherOrg,
      },
    });
    for (const [orgId, webhookId] of [[fx.orgId, fx.webhookId], [otherOrg, other.id]]) {
      await prisma.githubInstallation.create({
        data: { id: `ghi_${nanoid(10)}`, installationId: BigInt(900), events: [], webhookId, organizationId: orgId },
      });
    }

    const res = await deliver("installation", { action: "deleted", installation: { id: 900 } });
    expect(res.status).toBe(202);

    const rows = await prisma.auditLog.findMany({ orderBy: { organizationId: "asc" } });
    expect(rows.map((r) => r.organizationId).sort()).toEqual([fx.orgId, otherOrg].sort());
    for (const row of rows) {
      expect(row).toMatchObject({
        actorType: "system",
        actorUserId: null,
        actorLabel: "GitHub",
        action: "github.disconnect",
        targetType: "webhook",
        ip: null,
      });
    }
    expect(rows.find((r) => r.organizationId === fx.orgId)).toMatchObject({ targetId: fx.webhookId, targetName: "Deploys" });
    // A system actor has no user and no request context.
    for (const [sent] of adminAction.mock.calls) {
      expect(sent).not.toHaveProperty("userId");
      expect(sent).not.toHaveProperty("ip");
    }
  });

  it("installation.deleted for an unknown installation writes nothing", async () => {
    await deliver("installation", { action: "deleted", installation: { id: 901 } });
    expect(await auditCount()).toBe(0);
  });
});
