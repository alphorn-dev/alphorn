import { createHmac } from "crypto";
import { nanoid } from "nanoid";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db";
import { signCheckout } from "@/lib/billing/checkout-signature";

// Paddle env must be set before the route (and paddleEnv's cache) is first imported.
const SECRET = "pdl_test_webhook_secret";
const PRO_PRICE = "pri_test_pro";
process.env.PADDLE_API_KEY = "pdl_test_api_key";
process.env.PADDLE_WEBHOOK_SECRET = SECRET;
process.env.PADDLE_PRICE_ID_PRO = PRO_PRICE;
process.env.PADDLE_PRICE_ID_BUSINESS = "pri_test_business";
process.env.PADDLE_PRICE_ID_MESSAGE_PACK = "pri_test_pack";
process.env.NEXT_PUBLIC_PADDLE_CLIENT_TOKEN = "test_client_token";
process.env.BETTER_AUTH_SECRET ??= "test-secret-for-audit-settings-billing";

const state = vi.hoisted(() => ({
  orgId: "",
  userId: "",
  role: "owner" as "owner" | "admin" | "member",
  satisfies2FA: true,
  fakePaddle: null as unknown,
}));

vi.mock("@/lib/auth/server", () => {
  const session = () => ({
    user: { id: state.userId, email: "actor@example.test", emailVerified: true },
    session: { activeOrganizationId: state.orgId },
  });
  return {
    requireSession: async () => session(),
    requireOrgSession: async () => ({ session: session(), orgId: state.orgId }),
    requireAdminOrOwner: async () => {
      if (state.role === "member") throw new Error("forbidden");
      return { session: session(), orgId: state.orgId, role: state.role };
    },
    currentUserOrgs2FAGap: async () => [],
    currentUserSatisfies2FA: async () => state.satisfies2FA,
  };
});
vi.mock("@/lib/auth", () => ({ auth: { api: { setActiveOrganization: vi.fn() } } }));
vi.mock("@/lib/billing/paddle", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/billing/paddle")>();
  return { ...actual, getPaddle: () => state.fakePaddle ?? actual.getPaddle() };
});
// The real purge, with a hook to act on the database while it runs.
const purge = vi.hoisted(() => ({ during: async () => {}, calls: [] as string[][] }));
vi.mock("@/worker/retention", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/worker/retention")>();
  return {
    ...actual,
    deleteMessagesBefore: async (orgIds: string[], cutoff: Date) => {
      purge.calls.push(orgIds);
      const deleted = await actual.deleteMessagesBefore(orgIds, cutoff);
      await purge.during();
      return deleted;
    },
  };
});
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));

import * as settingsModule from "@/app/(dashboard)/settings/actions";
import * as billingModule from "@/app/(dashboard)/billing/actions";
import {
  deleteProject,
  updateOrgSettings,
  updateProjectName,
  updateRequireTwoFactor,
} from "@/app/(dashboard)/settings/actions";
import { cancelSubscription, startPlanChange } from "@/app/(dashboard)/billing/actions";
import { security } from "@/lib/security";

type Meta = Record<string, unknown> | null;

const rows = () => prisma.auditLog.findMany({ where: { organizationId: state.orgId } });

beforeEach(async () => {
  const suffix = nanoid(8);
  state.orgId = `org_${suffix}`;
  state.userId = `usr_${suffix}`;
  state.role = "owner";
  state.satisfies2FA = true;
  state.fakePaddle = null;
  purge.during = async () => {};
  purge.calls = [];
  await prisma.user.create({
    data: { id: state.userId, name: "Audit Actor", email: `actor-${suffix}@example.test` },
  });
  await prisma.organization.create({ data: { id: state.orgId, name: "Before name" } });
  await prisma.member.create({
    data: { id: `mem_${suffix}`, organizationId: state.orgId, userId: state.userId, role: "owner" },
  });
  vi.restoreAllMocks();
  vi.spyOn(security, "adminAction").mockResolvedValue(undefined as never);
});

// Every export of the two modules is listed here, either as mutating (TABLE, or deleteProject
// below) or read-only. A new export fails the equality test until someone classifies it.
const READ_ONLY_SETTINGS = ["getOrgSettings", "getOrgSecuritySettings", "getProjectName", "getOrgs2FARequirements"];
const READ_ONLY_BILLING = ["getBillingData", "getSubscriptionStatus", "getMessagePackCheckoutData", "getCustomerPortalUrl"];

const TABLE: {
  name: string;
  module: "settings" | "billing";
  run: () => Promise<unknown>;
  action: string;
  target: { type: string; id: () => string };
  metadata: Meta;
}[] = [
  {
    name: "updateProjectName",
    module: "settings",
    run: () => updateProjectName("  After name "),
    action: "project.rename",
    target: { type: "project", id: () => state.orgId },
    metadata: { from: "Before name", to: "After name" },
  },
  {
    name: "updateOrgSettings",
    module: "settings",
    run: async () => {
      const channelId = `ch_${nanoid(10)}`;
      await prisma.channel.create({
        data: { id: channelId, name: "c", type: "ntfy", config: {}, publicId: nanoid(), organizationId: state.orgId },
      });
      return updateOrgSettings({ failureNotificationChannelId: channelId });
    },
    action: "project.settings.update",
    target: { type: "project", id: () => state.orgId },
    metadata: { changed: ["failureNotificationChannelId"] },
  },
  {
    name: "updateRequireTwoFactor",
    module: "settings",
    run: () => updateRequireTwoFactor(true),
    action: "project.require_2fa.update",
    target: { type: "project", id: () => state.orgId },
    metadata: { enabled: true },
  },
  {
    name: "startPlanChange",
    module: "billing",
    run: () => {
      state.fakePaddle = { customers: { list: () => ({ next: async () => [{ id: "ctm_test" }] }) } };
      return startPlanChange("pro");
    },
    action: "billing.plan_change.start",
    target: { type: "subscription", id: () => state.orgId },
    metadata: { plan: "pro" },
  },
  {
    name: "cancelSubscription",
    module: "billing",
    run: async () => {
      await prisma.subscription.update({
        where: { organizationId: state.orgId },
        data: { paddleSubscriptionId: "sub_cancel" },
      });
      state.fakePaddle = { subscriptions: { cancel: vi.fn(async () => ({})) } };
      return cancelSubscription();
    },
    action: "billing.cancel",
    target: { type: "subscription", id: () => state.orgId },
    metadata: null,
  },
];

describe("audit rows for settings and billing actions", () => {
  it("lists every export of both modules", () => {
    const mutating = [...TABLE.filter((t) => t.module === "settings").map((t) => t.name), "deleteProject"];
    expect(Object.keys(settingsModule).sort()).toEqual([...READ_ONLY_SETTINGS, ...mutating].sort());
    expect(Object.keys(billingModule).sort()).toEqual(
      [...READ_ONLY_BILLING, ...TABLE.filter((t) => t.module === "billing").map((t) => t.name)].sort(),
    );
  });

  it.each(TABLE)("$name writes exactly one row", async (t) => {
    const result = await t.run();
    expect(result).toMatchObject({ ok: true });

    const found = await rows();
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      organizationId: state.orgId,
      actorType: "user",
      actorUserId: state.userId,
      action: t.action,
      targetType: t.target.type,
      targetId: t.target.id(),
    });
    expect(found[0].metadata).toEqual(t.metadata);
  });

  it("startPlanChange also writes one row when an existing subscription is changed in place", async () => {
    await prisma.subscription.update({
      where: { organizationId: state.orgId },
      data: { paddleSubscriptionId: "sub_live" },
    });
    state.fakePaddle = {
      subscriptions: {
        get: async () => ({ id: "sub_live", status: "active", scheduledChange: null, items: [] }),
        update: vi.fn(async () => ({})),
      },
    };
    expect(await startPlanChange("pro")).toEqual({ ok: true, data: { kind: "changed" } });
    const found = await rows();
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ action: "billing.plan_change.start", metadata: { plan: "pro" } });
  });

  it("a call that changes nothing writes no row", async () => {
    expect((await updateProjectName("Before name")).ok).toBe(true);
    expect((await updateRequireTwoFactor(false)).ok).toBe(true);

    // The subscription already has the plan, and nothing is scheduled.
    await prisma.subscription.update({ where: { organizationId: state.orgId }, data: { paddleSubscriptionId: "sub_live" } });
    state.fakePaddle = {
      subscriptions: {
        get: async () => ({ id: "sub_live", status: "active", scheduledChange: null, items: [{ price: { id: PRO_PRICE } }] }),
        update: vi.fn(async () => ({})),
      },
    };
    expect(await startPlanChange("pro")).toEqual({ ok: true, data: { kind: "changed" } });

    expect(await rows()).toHaveLength(0);
  });

  it("settings.update lists the changed key and stores no channel id", async () => {
    const channelId = `ch_${nanoid(10)}`;
    await prisma.channel.create({
      data: { id: channelId, name: "c", type: "ntfy", config: {}, publicId: nanoid(), organizationId: state.orgId },
    });
    expect(await updateOrgSettings({ failureNotificationChannelId: channelId })).toMatchObject({ ok: true });
    expect((await rows())[0].metadata).toEqual({ changed: ["failureNotificationChannelId"] });
  });

  it("settings.update writes no row when nothing changed", async () => {
    // No settings row yet, saving "none": unchanged.
    expect(await updateOrgSettings({ failureNotificationChannelId: null })).toMatchObject({ ok: true });
    expect(await rows()).toHaveLength(0);

    const channelId = `ch_${nanoid(10)}`;
    await prisma.channel.create({
      data: { id: channelId, name: "c", type: "ntfy", config: {}, publicId: nanoid(), organizationId: state.orgId },
    });
    await updateOrgSettings({ failureNotificationChannelId: channelId });
    await updateOrgSettings({ failureNotificationChannelId: channelId });
    expect(await rows()).toHaveLength(1);
    await updateOrgSettings({ failureNotificationChannelId: null });
    expect(await rows()).toHaveLength(2);
  });

  it("refused and invalid calls write no rows", async () => {
    // A plain member is refused by the auth helper.
    state.role = "member";
    await expect(updateProjectName("x")).rejects.toThrow("forbidden");
    await expect(updateOrgSettings({ failureNotificationChannelId: null })).rejects.toThrow("forbidden");
    await expect(startPlanChange("pro")).rejects.toThrow("forbidden");
    await expect(cancelSubscription()).rejects.toThrow("forbidden");
    // Owner-only checks inside updateRequireTwoFactor.
    await prisma.member.updateMany({ where: { organizationId: state.orgId }, data: { role: "member" } });
    expect(await updateRequireTwoFactor(true)).toMatchObject({ ok: false });
    await prisma.member.updateMany({ where: { organizationId: state.orgId }, data: { role: "owner" } });

    // Invalid input and failed preconditions.
    state.role = "owner";
    expect(await updateProjectName("   ")).toMatchObject({ ok: false });
    expect(await updateProjectName("x".repeat(101))).toMatchObject({ ok: false });
    expect(await updateOrgSettings({ failureNotificationChannelId: "nope" })).toMatchObject({ ok: false });
    expect(await updateOrgSettings({ failureNotificationChannelId: {} as unknown as string })).toMatchObject({ ok: false });
    expect(await updateRequireTwoFactor("yes" as unknown as boolean)).toMatchObject({ ok: false });
    state.satisfies2FA = false;
    expect(await updateRequireTwoFactor(true)).toMatchObject({ ok: false });
    expect(await startPlanChange("enterprise" as never)).toMatchObject({ ok: false });
    state.fakePaddle = { subscriptions: { cancel: vi.fn() } };
    expect(await cancelSubscription()).toMatchObject({ ok: false }); // no Paddle subscription

    expect(await rows()).toHaveLength(0);
  });

  it("forwards the require_2fa events to Pulseward as before", async () => {
    await updateRequireTwoFactor(true);
    await updateRequireTwoFactor(false);
    const calls = vi.mocked(security.adminAction).mock.calls.map(([c]) => c);
    expect(calls[0]).toMatchObject({
      userId: state.userId,
      action: "project.require_2fa.enable",
      target: `organization:${state.orgId}`,
      severity: "medium",
    });
    expect(calls[1]).toMatchObject({
      userId: state.userId,
      action: "project.require_2fa.disable",
      target: `organization:${state.orgId}`,
      severity: "high",
    });
    expect(calls[0]).not.toHaveProperty("metadata");
  });

  it("deleteProject only reports to Pulseward, and the project's rows cascade away", async () => {
    await updateProjectName("Renamed");
    expect(await rows()).toHaveLength(1);
    vi.mocked(security.adminAction).mockClear();

    expect(await deleteProject()).toMatchObject({ ok: true });

    expect(security.adminAction).toHaveBeenCalledTimes(1);
    expect(security.adminAction).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: state.userId,
        action: "project.delete",
        target: `organization:${state.orgId}`,
        severity: "high",
      }),
    );
    expect(await prisma.organization.count({ where: { id: state.orgId } })).toBe(0);
    expect(await rows()).toHaveLength(0);
    expect(purge.calls).toEqual([[state.orgId]]);
  });

  it("deleteProject purges nothing for a non-owner or a live subscription", async () => {
    await prisma.member.updateMany({ where: { organizationId: state.orgId }, data: { role: "admin" } });
    expect(await deleteProject()).toMatchObject({ ok: false });
    await prisma.member.updateMany({ where: { organizationId: state.orgId }, data: { role: "owner" } });
    const live = { plan: "pro", paddleSubscriptionId: `sub_${state.orgId}` };
    await prisma.subscription.update({ where: { organizationId: state.orgId }, data: live });
    expect(await deleteProject()).toMatchObject({ ok: false });
    expect(purge.calls).toEqual([]);
  });

  it("deleteProject keeps a project whose subscription started during the purge", async () => {
    purge.during = async () => {
      await prisma.subscription.update({
        where: { organizationId: state.orgId },
        data: { plan: "pro", paddleSubscriptionId: `sub_${state.orgId}` },
      });
    };
    expect(await deleteProject()).toMatchObject({ ok: false });
    expect(await prisma.organization.count({ where: { id: state.orgId } })).toBe(1);
  });

  it("deleteProject succeeds when a parallel attempt already deleted the project", async () => {
    purge.during = async () => {
      await prisma.organization.delete({ where: { id: state.orgId } });
    };
    expect(await deleteProject()).toMatchObject({ ok: true });
  });
});

function paddleEvent(
  eventType: string,
  opts: { id?: string; status?: string; updatedAt?: string; eventId?: string } = {},
) {
  const now = new Date().toISOString();
  return {
    event_id: opts.eventId ?? `evt_${nanoid(10)}`,
    notification_id: `ntf_${nanoid(10)}`,
    event_type: eventType,
    occurred_at: now,
    data: {
      id: opts.id ?? "sub_test",
      status: opts.status ?? "active",
      customer_id: "ctm_test",
      address_id: "add_test",
      currency_code: "EUR",
      created_at: now,
      updated_at: opts.updatedAt ?? now,
      collection_mode: "automatic",
      billing_cycle: { interval: "month", frequency: 1 },
      current_billing_period: {
        starts_at: now,
        ends_at: new Date(Date.now() + 30 * 86_400_000).toISOString(),
      },
      items: [
        {
          status: "active",
          quantity: 1,
          recurring: true,
          created_at: now,
          updated_at: now,
          price: { id: PRO_PRICE, product_id: "pro_test", description: "Plan", tax_mode: "account_setting" },
        },
      ],
      custom_data: { organizationId: state.orgId, organizationSignature: signCheckout(state.orgId, "ctm_test") },
    },
  };
}

async function deliver(event: object) {
  const body = JSON.stringify(event);
  const ts = Math.floor(Date.now() / 1000);
  const h1 = createHmac("sha256", SECRET).update(`${ts}:${body}`).digest("hex");
  const { POST } = await import("@/app/api/paddle/webhook/route");
  return POST(
    new Request("https://app.test/api/paddle/webhook", {
      method: "POST",
      headers: { "paddle-signature": `ts=${ts};h1=${h1}` },
      body,
    }),
  );
}

describe("audit rows for the Paddle webhook", () => {
  it("writes one system row per SubscriptionEvent, none for a replay", async () => {
    const created = paddleEvent("subscription.created");
    expect((await deliver(created)).status).toBe(200);

    let found = await rows();
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      organizationId: state.orgId,
      actorType: "system",
      actorLabel: "Paddle",
      actorUserId: null,
      action: "subscription.plan_changed",
      targetType: "subscription",
      targetId: state.orgId,
      ip: null,
    });
    expect(found[0].metadata).toEqual({ fromPlan: "free", toPlan: "pro", fromStatus: "active", toStatus: "active" });

    // Replay: the duplicate is skipped, no extra row.
    expect((await deliver(created)).status).toBe(200);
    expect(await rows()).toHaveLength(1);

    // A status change adds exactly one more row.
    await deliver(
      paddleEvent("subscription.past_due", {
        status: "past_due",
        updatedAt: new Date(Date.now() + 1000).toISOString(),
      }),
    );
    found = await rows();
    expect(found.map((r) => r.action).sort()).toEqual(["subscription.past_due", "subscription.plan_changed"]);
    expect(await prisma.subscriptionEvent.count({ where: { organizationId: state.orgId } })).toBe(2);
  });

  it("writes a row for a message pack purchase, and for the reset at the next billing period", async () => {
    await deliver(paddleEvent("subscription.created"));
    const now = new Date().toISOString();
    const purchase = {
      event_id: `evt_${nanoid(10)}`,
      notification_id: `ntf_${nanoid(10)}`,
      event_type: "transaction.completed",
      occurred_at: now,
      data: {
        id: `txn_${nanoid(10)}`,
        status: "completed",
        customer_id: "ctm_test",
        currency_code: "EUR",
        origin: "web",
        collection_mode: "automatic",
        items: [
          {
            quantity: 2,
            price: {
              id: "pri_test_pack",
              product_id: "pro_pack",
              description: "Message pack",
              tax_mode: "account_setting",
              unit_price: { amount: "500", currency_code: "EUR" },
              quantity: { minimum: 1, maximum: 10 },
              status: "active",
            },
          },
        ],
        payments: [],
        custom_data: { organizationId: state.orgId, organizationSignature: signCheckout(state.orgId, "ctm_test") },
        created_at: now,
        updated_at: now,
      },
    };
    expect((await deliver(purchase)).status).toBe(200);
    expect((await deliver(purchase)).status).toBe(200); // replay

    const packRows = async (action: string) => (await rows()).filter((r) => r.action === action);
    const bought = await packRows("billing.message_pack.purchase");
    expect(bought).toHaveLength(1);
    expect(bought[0]).toMatchObject({ actorType: "system", actorLabel: "Paddle", targetType: "subscription", ip: null });
    expect(bought[0].metadata).toEqual({ packs: 2 });

    // The next billing period starts: the packs are gone.
    await deliver(paddleEvent("subscription.updated", { updatedAt: new Date(Date.now() + 1000).toISOString() }));
    const reset = await packRows("billing.message_pack.reset");
    expect(reset).toHaveLength(1);
    expect(reset[0].metadata).toEqual({ packs: 2 });
  });

  it("writes no row when the event changes nothing", async () => {
    await deliver(paddleEvent("subscription.created"));
    // Same plan and status again: no SubscriptionEvent, so no audit row.
    await deliver(paddleEvent("subscription.updated", { updatedAt: new Date(Date.now() + 1000).toISOString() }));
    expect(await rows()).toHaveLength(1);
  });

  it("writes the row only after the transaction has committed, and a failing insert does not fail the webhook", async () => {
    const seen: number[] = [];
    const create = prisma.auditLog.create.bind(prisma.auditLog);
    vi.spyOn(prisma.auditLog, "create").mockImplementation((async (args: never) => {
      // Visible from another connection only if the surrounding transaction has committed.
      seen.push(await prisma.subscriptionEvent.count({ where: { organizationId: state.orgId } }));
      return create(args);
    }) as never);

    expect((await deliver(paddleEvent("subscription.created"))).status).toBe(200);
    expect(seen).toEqual([1]);
    expect(await rows()).toHaveLength(1);

    vi.mocked(prisma.auditLog.create).mockRejectedValue(new Error("insert failed"));
    const res = await deliver(
      paddleEvent("subscription.paused", { status: "paused", updatedAt: new Date(Date.now() + 1000).toISOString() }),
    );
    expect(res.status).toBe(200);
    expect(await rows()).toHaveLength(1);
  });

  it("answers 200 for an applied event when the post-commit audit read fails", async () => {
    vi.spyOn(prisma.subscriptionEvent, "findMany").mockRejectedValue(new Error("db blip"));
    expect((await deliver(paddleEvent("subscription.created"))).status).toBe(200);
    expect(await prisma.subscription.findUnique({ where: { organizationId: state.orgId } })).toMatchObject({
      plan: "pro",
    });
    expect(await rows()).toHaveLength(0);
  });
});
