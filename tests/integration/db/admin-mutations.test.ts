import { beforeEach, describe, expect, it, vi } from "vitest";
import { nanoid } from "nanoid";
import { prisma } from "@/lib/db";

// The auth chain itself is covered by admin-auth.test.ts; here the admin is a given.
const mocks = vi.hoisted(() => ({ adminId: "", billing: true }));
vi.mock("@/lib/auth/server", () => ({
  requireInstanceAdmin: async () => ({ session: { user: { id: mocks.adminId } } }),
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-real-ip": "198.51.100.7" }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/billing/paddle", () => ({ isBillingEnabled: () => mocks.billing }));

import { security } from "@/lib/security";
import { logger } from "@/lib/logger";
import { checkMessageQuotaForSubscription, getOrCreateSubscription, getOrgLimits } from "@/lib/billing/subscription";
import { auth } from "@/lib/auth";
import {
  lockUser,
  markEmailVerified,
  resetSecondFactor,
  setLimitOverrides,
  setManualPlan,
  signOutEverywhere,
  unlockUser,
} from "@/app/admin/actions";

const adminAction = vi.spyOn(security, "adminAction").mockResolvedValue(undefined);

const NO_OVERRIDES = {
  overrideMessageLimit: "",
  overrideWebhookLimit: "",
  overrideChannelLimit: "",
  overrideRetentionDays: "",
};

async function createUser(extra: { twoFactorEnabled?: boolean; disabledAt?: Date } = {}) {
  const id = `usr_${nanoid(10)}`;
  await prisma.user.create({ data: { id, email: `${id}@example.com`, name: "U", ...extra } });
  return id;
}

async function createOrg() {
  const id = `org_${nanoid(10)}`;
  await prisma.organization.create({ data: { id, name: `Project ${id}` } });
  return id;
}

beforeEach(async () => {
  // setup.ts truncates only tables that cascade from Organization / User; AdminAction has no FK.
  await prisma.adminAction.deleteMany();
  mocks.billing = true;
  mocks.adminId = await createUser();
  adminAction.mockClear();
});

describe("setLimitOverrides", () => {
  it.each([
    ["", null],
    [-1, -1],
    ["-1", -1],
    [1, 1],
    ["250", 250],
  ])("accepts %j as %j", async (value, stored) => {
    const orgId = await createOrg();
    const res = await setLimitOverrides(orgId, { ...NO_OVERRIDES, overrideMessageLimit: value });
    expect(res).toEqual({ ok: true, data: undefined });
    const sub = await prisma.subscription.findUnique({ where: { organizationId: orgId } });
    expect(sub?.overrideMessageLimit).toBe(stored);
  });

  it.each([0, "0", -2, "-2", 1.5, "1.5", "abc", " ", 2 ** 31])("rejects %j", async (value) => {
    const orgId = await createOrg();
    const res = await setLimitOverrides(orgId, { ...NO_OVERRIDES, overrideChannelLimit: value });
    expect(res.ok).toBe(false);
    const sub = await prisma.subscription.findUnique({ where: { organizationId: orgId } });
    expect(sub?.overrideChannelLimit ?? null).toBeNull();
    expect(await prisma.auditLog.count()).toBe(0);
  });

  it("is refused when billing is disabled", async () => {
    const orgId = await createOrg();
    mocks.billing = false;
    const res = await setLimitOverrides(orgId, { ...NO_OVERRIDES, overrideMessageLimit: 10 });
    expect(res.ok).toBe(false);
    const sub = await prisma.subscription.findUnique({ where: { organizationId: orgId } });
    expect(sub?.overrideMessageLimit ?? null).toBeNull();
    expect(await prisma.auditLog.count()).toBe(0);
  });

  it("refuses an unknown project", async () => {
    expect(await setLimitOverrides("org_missing", NO_OVERRIDES)).toEqual({ ok: false, error: "Project not found" });
  });

  it("changes the effective limit immediately and writes one admin audit row", async () => {
    const orgId = await createOrg();
    const hour = new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000);
    await prisma.usageCounter.create({ data: { organizationId: orgId, hour, count: 100 } });

    expect((await getOrgLimits(orgId))?.messages).toBe(3000);
    expect(await checkMessageQuotaForSubscription(orgId, await getOrCreateSubscription(orgId))).toMatchObject({
      allowed: true,
    });

    const res = await setLimitOverrides(orgId, { ...NO_OVERRIDES, overrideMessageLimit: "50" });
    expect(res.ok).toBe(true);

    expect((await getOrgLimits(orgId))?.messages).toBe(50);
    expect(await checkMessageQuotaForSubscription(orgId, await getOrCreateSubscription(orgId))).toMatchObject({
      allowed: false,
      limit: 50,
      usage: 100,
    });

    const rows = await prisma.auditLog.findMany({ where: { organizationId: orgId } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      action: "subscription.override.update",
      actorType: "admin",
      actorUserId: null,
      actorLabel: "Alphorn admin",
      targetType: "project",
      targetId: orgId,
      ip: null,
    });
    expect(rows[0].metadata).toMatchObject({ changed: ["overrideMessageLimit"], overrideMessageLimit: 50 });
    expect(adminAction).toHaveBeenCalledTimes(1);
    expect(adminAction.mock.calls[0][0]).toMatchObject({
      userId: mocks.adminId,
      action: "subscription.override.update",
      target: `project:${orgId}`,
      ip: "198.51.100.7",
    });
  });

  it("writes no audit row when nothing changed", async () => {
    const orgId = await createOrg();
    const overrides = { ...NO_OVERRIDES, overrideWebhookLimit: 3 };
    expect((await setLimitOverrides(orgId, overrides)).ok).toBe(true);
    expect((await setLimitOverrides(orgId, overrides)).ok).toBe(true);
    expect((await setLimitOverrides(orgId, { ...overrides, overrideWebhookLimit: "3" })).ok).toBe(true);
    expect(await prisma.auditLog.count({ where: { organizationId: orgId } })).toBe(1);
  });

  it("a lowered override disables the webhooks above it, as a downgrade does", async () => {
    const orgId = await createOrg();
    for (let i = 0; i < 3; i++) {
      await prisma.webhook.create({
        data: {
          id: `wh_${nanoid(8)}`,
          name: `Hook ${i}`,
          apiKeyHash: nanoid(32),
          apiKeyPrefix: "alp_test",
          publicId: nanoid(12),
          organizationId: orgId,
          createdAt: new Date(Date.UTC(2026, 0, 1 + i)),
        },
      });
    }
    expect((await setLimitOverrides(orgId, { ...NO_OVERRIDES, overrideWebhookLimit: 1 })).ok).toBe(true);
    const hooks = await prisma.webhook.findMany({ where: { organizationId: orgId }, orderBy: { createdAt: "asc" } });
    expect(hooks.map((h) => h.enabled)).toEqual([true, false, false]);
  });

  it("creates the Subscription row for a project without one", async () => {
    const orgId = await createOrg();
    await prisma.subscription.deleteMany({ where: { organizationId: orgId } });
    expect((await setLimitOverrides(orgId, { ...NO_OVERRIDES, overrideWebhookLimit: -1 })).ok).toBe(true);
    const sub = await prisma.subscription.findUnique({ where: { organizationId: orgId } });
    expect(sub).toMatchObject({ plan: "free", status: "active", overrideWebhookLimit: -1 });
  });
});

describe("setManualPlan", () => {
  it("sets the plan without a Paddle subscription, with an event and an audit row", async () => {
    const orgId = await createOrg();
    expect(await setManualPlan(orgId, "enterprise")).toEqual({ ok: true, data: undefined });

    expect(await prisma.subscription.findUnique({ where: { organizationId: orgId } })).toMatchObject({
      plan: "enterprise",
      status: "active",
    });
    const events = await prisma.subscriptionEvent.findMany({ where: { organizationId: orgId } });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "plan_changed", fromPlan: "free", toPlan: "enterprise", paddleEventId: null });

    const rows = await prisma.auditLog.findMany({ where: { organizationId: orgId } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      action: "subscription.plan.update",
      actorType: "admin",
      actorUserId: null,
      actorLabel: "Alphorn admin",
      metadata: { from: "free", to: "enterprise" },
    });
    expect(adminAction.mock.calls[0][0]).toMatchObject({ userId: mocks.adminId, action: "subscription.plan.update" });
  });

  it("works for a project without a Subscription row", async () => {
    const orgId = await createOrg();
    await prisma.subscription.deleteMany({ where: { organizationId: orgId } });
    expect((await setManualPlan(orgId, "pro")).ok).toBe(true);
    expect((await prisma.subscription.findUnique({ where: { organizationId: orgId } }))?.plan).toBe("pro");
    const events = await prisma.subscriptionEvent.findMany({ where: { organizationId: orgId } });
    expect(events.map((e) => e.type)).toEqual(["plan_changed"]);
    expect(await prisma.auditLog.count({ where: { organizationId: orgId } })).toBe(1);
  });

  it("takes over from a Paddle subscription that has ended, but not from one that still runs out", async () => {
    const orgId = await createOrg();
    const where = { organizationId: orgId };
    const ended = {
      plan: "pro",
      status: "cancelled",
      paddleSubscriptionId: `sub_${nanoid(8)}`,
      currentPeriodStart: new Date(Date.now() - 40 * 86_400_000),
      purchasedPacks: 2,
    };
    await prisma.subscription.update({ where, data: { ...ended, currentPeriodEnd: new Date(Date.now() + 60_000) } });
    expect(await setManualPlan(orgId, "enterprise")).toMatchObject({ ok: false });

    await prisma.subscription.update({ where, data: { currentPeriodEnd: new Date(Date.now() - 60_000) } });
    expect((await setManualPlan(orgId, "enterprise")).ok).toBe(true);
    expect(await prisma.subscription.findUnique({ where })).toMatchObject({
      plan: "enterprise",
      status: "active",
      paddleSubscriptionId: null,
      currentPeriodStart: null,
      currentPeriodEnd: null,
      purchasedPacks: 0,
    });
  });

  it("refuses a Paddle-managed subscription and changes nothing", async () => {
    const orgId = await createOrg();
    await prisma.subscription.update({
      where: { organizationId: orgId },
      data: { plan: "pro", paddleSubscriptionId: `sub_${nanoid(8)}` },
    });
    expect(await setManualPlan(orgId, "enterprise")).toEqual({
      ok: false,
      error: "This subscription is managed by Paddle",
    });
    expect((await prisma.subscription.findUnique({ where: { organizationId: orgId } }))?.plan).toBe("pro");
    expect(await prisma.subscriptionEvent.count()).toBe(0);
    expect(await prisma.auditLog.count()).toBe(0);
  });

  it("is refused when billing is disabled and changes nothing", async () => {
    const orgId = await createOrg();
    mocks.billing = false;
    expect((await setManualPlan(orgId, "enterprise")).ok).toBe(false);
    expect((await prisma.subscription.findUnique({ where: { organizationId: orgId } }))?.plan).toBe("free");
    expect(await prisma.subscriptionEvent.count()).toBe(0);
    expect(await prisma.auditLog.count()).toBe(0);
  });

  it("rejects an unknown plan", async () => {
    const orgId = await createOrg();
    expect((await setManualPlan(orgId, "platinum")).ok).toBe(false);
    expect((await prisma.subscription.findUnique({ where: { organizationId: orgId } }))?.plan).toBe("free");
  });
});

describe("user actions", () => {
  async function seedFactors(userId: string) {
    await prisma.passkey.create({
      data: { id: nanoid(), userId, publicKey: "pk", credentialID: nanoid(), counter: 0, deviceType: "x", backedUp: false },
    });
    await prisma.twoFactor.create({ data: { id: nanoid(), userId, secret: "s", backupCodes: "b" } });
    for (let i = 0; i < 2; i++) {
      await prisma.session.create({
        data: { id: nanoid(), userId, token: nanoid(), expiresAt: new Date(Date.now() + 3_600_000) },
      });
    }
  }

  async function factorRows(userId: string) {
    return {
      passkeys: await prisma.passkey.count({ where: { userId } }),
      twoFactors: await prisma.twoFactor.count({ where: { userId } }),
      sessions: await prisma.session.count({ where: { userId } }),
      twoFactorEnabled: (await prisma.user.findUniqueOrThrow({ where: { id: userId } })).twoFactorEnabled,
    };
  }

  it("resetSecondFactor removes passkeys, authenticator and sessions of that user only", async () => {
    const target = await createUser({ twoFactorEnabled: true });
    const bystander = await createUser({ twoFactorEnabled: true });
    await seedFactors(target);
    await seedFactors(bystander);

    expect(await resetSecondFactor(target)).toEqual({ ok: true, data: { passkeys: 1, twoFactors: 1, sessions: 2 } });
    expect(await factorRows(target)).toEqual({ passkeys: 0, twoFactors: 0, sessions: 0, twoFactorEnabled: false });
    expect(await factorRows(bystander)).toEqual({ passkeys: 1, twoFactors: 1, sessions: 2, twoFactorEnabled: true });
  });

  it("signOutEverywhere deletes every session of the user", async () => {
    const target = await createUser();
    await seedFactors(target);
    expect((await signOutEverywhere(target)).ok).toBe(true);
    expect(await factorRows(target)).toMatchObject({ sessions: 0, passkeys: 1, twoFactors: 1 });
  });

  it("markEmailVerified refuses an address on the instance admin list (it would make an admin)", async () => {
    const target = await createUser();
    vi.stubEnv("INSTANCE_ADMIN_EMAILS", `${target}@example.com`);
    try {
      expect(await markEmailVerified(target)).toEqual({
        ok: false,
        error: "Addresses on the instance admin list are verified by email link or OAuth sign-in only",
      });
    } finally {
      vi.unstubAllEnvs();
    }
    expect((await prisma.user.findUniqueOrThrow({ where: { id: target } })).emailVerified).toBe(false);
    expect(await prisma.adminAction.count()).toBe(0);
  });

  it("markEmailVerified sets emailVerified", async () => {
    const target = await createUser();
    expect((await markEmailVerified(target)).ok).toBe(true);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: target } })).emailVerified).toBe(true);
  });

  it.each([
    ["resetSecondFactor", resetSecondFactor, "admin.user.reset_2fa"],
    ["signOutEverywhere", signOutEverywhere, "admin.user.sign_out_everywhere"],
    ["markEmailVerified", markEmailVerified, "admin.user.verify_email"],
  ] as const)("%s reports a high Pulseward event without PII and no audit row", async (_name, action, event) => {
    const info = vi.spyOn(logger, "info");
    const target = await createUser();
    await action(target);
    expect(adminAction).toHaveBeenCalledTimes(1);
    expect(adminAction.mock.calls[0][0]).toMatchObject({
      userId: mocks.adminId,
      action: event,
      target: `user:${target}`,
      severity: "high",
      ip: "198.51.100.7",
    });
    expect(JSON.stringify(adminAction.mock.calls[0][0])).not.toContain("@example.com");
    expect(JSON.stringify(info.mock.calls)).not.toContain("@example.com");
    expect(await prisma.auditLog.count()).toBe(0);
    info.mockRestore();
  });

  it.each([resetSecondFactor, signOutEverywhere, markEmailVerified])("refuses an unknown user", async (action) => {
    expect(await action("usr_missing")).toEqual({ ok: false, error: "User not found" });
    expect(adminAction).not.toHaveBeenCalled();
  });
});

describe("rate limit", () => {
  it("refuses the 31st admin action within a minute", async () => {
    const target = await createUser();
    for (let i = 0; i < 30; i++) expect((await markEmailVerified(target)).ok).toBe(true);
    const res = await markEmailVerified(target);
    expect(res.ok).toBe(false);
    expect(adminAction).toHaveBeenCalledTimes(30);
  });
});

describe("operator log (AdminAction)", () => {
  it("setLimitOverrides writes one row with the changed fields, none on a no-op", async () => {
    const orgId = await createOrg();
    await setLimitOverrides(orgId, { ...NO_OVERRIDES, overrideChannelLimit: 7 });
    await setLimitOverrides(orgId, { ...NO_OVERRIDES, overrideChannelLimit: 7 });
    const rows = await prisma.adminAction.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      adminUserId: mocks.adminId,
      adminEmail: `${mocks.adminId}@example.com`,
      action: "subscription.override.update",
      targetType: "project",
      targetId: orgId,
      targetName: `Project ${orgId}`,
      metadata: { overrideChannelLimit: 7 },
    });
  });

  it("setManualPlan writes from, to and expiresAt", async () => {
    const orgId = await createOrg();
    await setManualPlan(orgId, "pro", "2099-03-04");
    const rows = await prisma.adminAction.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      action: "subscription.plan.update",
      targetType: "project",
      targetId: orgId,
      metadata: { from: "free", to: "pro", expiresAt: "2099-03-04T23:59:59.999Z" },
    });
  });

  it.each([
    ["resetSecondFactor", resetSecondFactor, "admin.user.reset_2fa"],
    ["signOutEverywhere", signOutEverywhere, "admin.user.sign_out_everywhere"],
    ["markEmailVerified", markEmailVerified, "admin.user.verify_email"],
    ["lockUser", lockUser, "admin.user.lock"],
  ] as const)("%s writes one row named after the user", async (_name, action, event) => {
    const target = await createUser();
    expect((await action(target)).ok).toBe(true);
    const rows = await prisma.adminAction.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ action: event, targetType: "user", targetId: target, targetName: "U", metadata: null });
  });

  // The row carries the admin's email: without the admin's account it cannot be written.
  it.each([
    ["resetSecondFactor", resetSecondFactor, {}],
    ["signOutEverywhere", signOutEverywhere, {}],
    ["markEmailVerified", markEmailVerified, {}],
    ["lockUser", lockUser, {}],
    ["unlockUser", unlockUser, { disabledAt: new Date() }],
  ] as const)("%s changes nothing when its row cannot be written", async (_name, action, extra) => {
    const target = await createUser({ twoFactorEnabled: true, ...extra });
    await prisma.session.create({
      data: { id: nanoid(), userId: target, token: nanoid(), expiresAt: new Date(Date.now() + 3_600_000) },
    });
    const state = async () =>
      JSON.stringify([
        await prisma.user.findUniqueOrThrow({
          where: { id: target },
          select: { emailVerified: true, twoFactorEnabled: true, disabledAt: true },
        }),
        await prisma.session.count({ where: { userId: target } }),
      ]);
    const before = await state();
    mocks.adminId = "usr_gone";

    const result = await action(target).catch(() => ({ ok: false }));

    expect(result.ok).toBe(false);
    expect(await state()).toBe(before);
    expect(await prisma.adminAction.count()).toBe(0);
  });

  it("a refused action writes no row", async () => {
    await setManualPlan("org_missing", "pro");
    await lockUser("usr_missing");
    expect(await prisma.adminAction.count()).toBe(0);
  });
});

describe("lockUser / unlockUser", () => {
  const PASSWORD = "correct-horse-battery-1";

  async function signUp() {
    const email = `u_${nanoid(8).toLowerCase()}@example.com`;
    const { user } = await auth.api.signUpEmail({ body: { email, password: PASSWORD, name: "Locked" } });
    return { id: user.id, email };
  }
  const signIn = (email: string) => auth.api.signInEmail({ body: { email, password: PASSWORD } });

  it("locks: sessions are gone and the correct password no longer signs in; unlock restores it", async () => {
    const u = await signUp();
    await signIn(u.email);
    expect(await prisma.session.count({ where: { userId: u.id } })).toBeGreaterThan(0);

    expect(await lockUser(u.id)).toEqual({ ok: true, data: undefined });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).disabledAt).toBeInstanceOf(Date);
    expect(await prisma.session.count({ where: { userId: u.id } })).toBe(0);
    await expect(signIn(u.email)).rejects.toMatchObject({ statusCode: 403, body: { code: "SIGN_IN_BLOCKED" } });
    expect(await prisma.session.count({ where: { userId: u.id } })).toBe(0);

    expect(await unlockUser(u.id)).toEqual({ ok: true, data: undefined });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).disabledAt).toBeNull();
    await expect(signIn(u.email)).resolves.toMatchObject({ user: { id: u.id } });

    expect((await prisma.adminAction.findMany({ orderBy: { createdAt: "asc" } })).map((r) => r.action)).toEqual([
      "admin.user.lock",
      "admin.user.unlock",
    ]);
    expect(adminAction.mock.calls.map((c) => c[0].action)).toEqual(["admin.user.lock", "admin.user.unlock"]);
  });

  it("a session created by a sign-in that raced the lock is removed when it is created", async () => {
    // The sign-in passed assertSignInAllowed before the lock and inserts its session after.
    const u = await signUp();
    await prisma.user.update({ where: { id: u.id }, data: { disabledAt: new Date() } });
    const { reportSignIn } = await import("@/lib/auth/security-hooks");
    await prisma.session.create({
      data: { id: nanoid(), userId: u.id, token: nanoid(), expiresAt: new Date(Date.now() + 3_600_000) },
    });
    await reportSignIn(u.id, null);
    expect(await prisma.session.count({ where: { userId: u.id } })).toBe(0);
  });

  it("refuses to lock yourself", async () => {
    expect(await lockUser(mocks.adminId)).toEqual({ ok: false, error: "You cannot lock your own account" });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: mocks.adminId } })).disabledAt).toBeNull();
  });

  it("locks an unverified account that only holds a listed address: it is no instance admin", async () => {
    const squatter = await createUser();
    vi.stubEnv("INSTANCE_ADMIN_EMAILS", `${squatter}@example.com`);
    try {
      expect((await lockUser(squatter)).ok).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
    expect((await prisma.user.findUniqueOrThrow({ where: { id: squatter } })).disabledAt).toBeInstanceOf(Date);
  });

  it("a second lock still removes sessions the first one left behind", async () => {
    // The lock committed, then the session delete failed: the retry must not stop at "already locked".
    const target = await createUser();
    await prisma.user.update({ where: { id: target }, data: { disabledAt: new Date() } });
    await prisma.session.create({
      data: { id: nanoid(), userId: target, token: nanoid(), expiresAt: new Date(Date.now() + 3_600_000) },
    });
    expect(await lockUser(target)).toEqual({ ok: false, error: "This account is already locked" });
    expect(await prisma.session.count({ where: { userId: target } })).toBe(0);
  });

  it("refuses to lock an instance admin (listed and verified)", async () => {
    const other = await createUser();
    await prisma.user.update({ where: { id: other }, data: { emailVerified: true } });
    vi.stubEnv("INSTANCE_ADMIN_EMAILS", `someone@example.com, ${other.toUpperCase()}@EXAMPLE.COM`);
    try {
      expect(await lockUser(other)).toEqual({ ok: false, error: "Instance admin accounts cannot be locked" });
    } finally {
      vi.unstubAllEnvs();
    }
    expect((await prisma.user.findUniqueOrThrow({ where: { id: other } })).disabledAt).toBeNull();
    expect(await prisma.adminAction.count()).toBe(0);
  });

  it("refuses to lock a locked account or unlock an unlocked one", async () => {
    const target = await createUser();
    expect(await unlockUser(target)).toEqual({ ok: false, error: "This account is not locked" });
    expect((await lockUser(target)).ok).toBe(true);
    expect(await lockUser(target)).toEqual({ ok: false, error: "This account is already locked" });
    expect(await prisma.adminAction.count()).toBe(1);
  });

  it.each([lockUser, unlockUser])("refuses an unknown user", async (action) => {
    expect(await action("usr_missing")).toEqual({ ok: false, error: "User not found" });
  });
});

describe("setManualPlan expiry", () => {
  async function createWebhooks(orgId: string, n: number) {
    for (let i = 0; i < n; i++) {
      await prisma.webhook.create({
        data: {
          id: `wh_${nanoid(10)}`,
          name: "w",
          apiKeyHash: `hash_${nanoid(20)}`,
          apiKeyPrefix: "alp_test",
          publicId: nanoid(12),
          organizationId: orgId,
          createdAt: new Date(Date.now() - (n - i) * 1000),
        },
      });
    }
  }

  it("stores the end of the chosen day in UTC; without a date the expiry is cleared", async () => {
    const orgId = await createOrg();
    expect((await setManualPlan(orgId, "business", "2099-01-31")).ok).toBe(true);
    expect((await prisma.subscription.findUniqueOrThrow({ where: { organizationId: orgId } })).manualPlanExpiresAt).toEqual(
      new Date("2099-01-31T23:59:59.999Z"),
    );
    expect((await setManualPlan(orgId, "business")).ok).toBe(true);
    expect((await prisma.subscription.findUniqueOrThrow({ where: { organizationId: orgId } })).manualPlanExpiresAt).toBeNull();
    expect(await prisma.subscriptionEvent.count({ where: { organizationId: orgId } })).toBe(1);
    expect(await prisma.adminAction.count()).toBe(2);
  });

  it("is a no-op when plan and date are unchanged", async () => {
    const orgId = await createOrg();
    await setManualPlan(orgId, "pro", "2099-01-31");
    await setManualPlan(orgId, "pro", "2099-01-31");
    await setManualPlan(orgId, "free");
    await setManualPlan(orgId, "free");
    expect(await prisma.adminAction.count()).toBe(2);
    expect(await prisma.auditLog.count({ where: { organizationId: orgId } })).toBe(2);
  });

  it.each([
    ["pro", "2000-01-01", "The end date must be in the future"],
    ["pro", "2099-02-31", "Enter a valid date"],
    ["pro", "tomorrow", "Enter a valid date"],
    ["free", "2099-01-31", "The free plan has no end date"],
  ])("rejects %s ending %j", async (plan, date, error) => {
    const orgId = await createOrg();
    expect(await setManualPlan(orgId, plan, date)).toEqual({ ok: false, error });
    expect(await prisma.subscription.findUniqueOrThrow({ where: { organizationId: orgId } })).toMatchObject({
      plan: "free",
      manualPlanExpiresAt: null,
    });
    expect(await prisma.adminAction.count()).toBe(0);
  });

  it("a manual downgrade disables what exceeds the lower plan", async () => {
    const orgId = await createOrg();
    expect((await setManualPlan(orgId, "business")).ok).toBe(true);
    await createWebhooks(orgId, 5);
    expect((await setManualPlan(orgId, "free")).ok).toBe(true);
    expect(await prisma.webhook.count({ where: { organizationId: orgId, enabled: true } })).toBe(3);
  });
});
