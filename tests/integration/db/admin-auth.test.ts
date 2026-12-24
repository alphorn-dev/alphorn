// The instance admin boundary over the real auth chain: a real Better Auth session cookie,
// served through next/headers, the real requireSession() / requireInstanceAdmin() /
// sessionSatisfies2FA(). @/lib/auth/server and two-factor-policy are deliberately not mocked.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nanoid } from "nanoid";
import { prisma } from "@/lib/db";

const state = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock("next/headers", () => ({ headers: async () => state.headers }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/billing/paddle", () => ({ isBillingEnabled: () => true }));

import { auth } from "@/lib/auth";
import { getRawSession, requireInstanceAdmin, requireSession } from "@/lib/auth/server";

const actions = (await import("@/app/admin/actions")) as unknown as Record<
  string,
  (...args: unknown[]) => Promise<unknown>
>;
const EXPORTS = Object.keys(actions);

type Targets = { orgId: string; victimId: string; lockedId: string };

// Valid arguments per action, so "proceeds" shows a real change. A new export without an
// entry here fails the "listed with 2FA" row.
const ARGS: Record<string, (t: Targets) => unknown[]> = {
  setLimitOverrides: (t) => [
    t.orgId,
    { overrideMessageLimit: 5, overrideWebhookLimit: "", overrideChannelLimit: "", overrideRetentionDays: "" },
  ],
  setManualPlan: (t) => [t.orgId, "enterprise"],
  resetSecondFactor: (t) => [t.victimId],
  signOutEverywhere: (t) => [t.victimId],
  markEmailVerified: (t) => [t.victimId],
  lockUser: (t) => [t.victimId],
  unlockUser: (t) => [t.lockedId],
};

type Case =
  | "env unset, project owner"
  | "not listed"
  | "listed, address not verified, with 2FA"
  | "listed without 2FA"
  | "listed with 2FA";
const CASES: [Case, string][] = [
  ["env unset, project owner", "notFound"],
  ["not listed", "notFound"],
  ["listed, address not verified, with 2FA", "notFound"],
  ["listed without 2FA", "redirect:/admin/two-factor"],
  ["listed with 2FA", "proceeds"],
];

afterEach(() => {
  vi.unstubAllEnvs();
});

beforeEach(() => {
  state.headers = new Headers();
});

/** Signs up a real user and serves its session cookie through next/headers. */
async function signIn(): Promise<{ userId: string; email: string }> {
  const email = `admin_${nanoid(8).toLowerCase()}@example.com`;
  const { headers, response } = await auth.api.signUpEmail({
    body: { email, password: "correct-horse-battery-1", name: "A" },
    returnHeaders: true,
  });
  state.headers = new Headers({
    cookie: headers.getSetCookie().map((c) => c.split(";")[0]).join("; "),
  });
  return { userId: response.user.id, email };
}

async function seedTargets(): Promise<Targets> {
  const victimId = `usr_${nanoid(10)}`;
  await prisma.user.create({
    data: { id: victimId, email: `${victimId}@example.com`, name: "V", twoFactorEnabled: true },
  });
  await prisma.passkey.create({
    data: { id: nanoid(), userId: victimId, publicKey: "pk", credentialID: nanoid(), counter: 0, deviceType: "x", backedUp: false },
  });
  await prisma.session.create({
    data: { id: nanoid(), userId: victimId, token: nanoid(), expiresAt: new Date(Date.now() + 3_600_000) },
  });
  const orgId = `org_${nanoid(10)}`;
  await prisma.organization.create({ data: { id: orgId, name: "Target" } });
  const lockedId = `usr_${nanoid(10)}`;
  await prisma.user.create({ data: { id: lockedId, email: `${lockedId}@example.com`, name: "L", disabledAt: new Date() } });
  return { orgId, victimId, lockedId };
}

async function setup(c: Case): Promise<Targets & { userId: string }> {
  const { userId, email } = await signIn();
  const targets = await seedTargets();
  switch (c) {
    case "env unset, project owner":
      vi.stubEnv("INSTANCE_ADMIN_EMAILS", undefined);
      await prisma.member.create({
        data: { id: `mem_${nanoid(10)}`, organizationId: targets.orgId, userId, role: "owner" },
      });
      break;
    case "not listed":
      vi.stubEnv("INSTANCE_ADMIN_EMAILS", `someone_else@example.com,${targets.victimId}@example.com`);
      break;
    case "listed, address not verified, with 2FA":
      // A fresh sign-up is unverified: anyone could have registered the listed address.
      vi.stubEnv("INSTANCE_ADMIN_EMAILS", email);
      await prisma.user.update({ where: { id: userId }, data: { twoFactorEnabled: true } });
      await prisma.session.updateMany({ where: { userId }, data: { secondFactorAt: new Date() } });
      break;
    case "listed without 2FA":
      // No factor at all: the session is not pending, so requireSession() lets it through.
      vi.stubEnv("INSTANCE_ADMIN_EMAILS", email);
      await prisma.user.update({ where: { id: userId }, data: { emailVerified: true } });
      break;
    case "listed with 2FA":
      vi.stubEnv("INSTANCE_ADMIN_EMAILS", email);
      await prisma.user.update({ where: { id: userId }, data: { emailVerified: true, twoFactorEnabled: true } });
      await prisma.session.updateMany({ where: { userId }, data: { secondFactorAt: new Date() } });
      break;
  }
  return { ...targets, userId };
}

/** Everything an admin action could change. */
async function snapshot(t: Targets): Promise<string> {
  return JSON.stringify({
    sub: await prisma.subscription.findUnique({
      where: { organizationId: t.orgId },
      select: { plan: true, status: true, overrideMessageLimit: true },
    }),
    victim: await prisma.user.findUnique({
      where: { id: t.victimId },
      select: { emailVerified: true, twoFactorEnabled: true, disabledAt: true },
    }),
    locked: await prisma.user.findUnique({ where: { id: t.lockedId }, select: { disabledAt: true } }),
    sessions: await prisma.session.count({ where: { userId: t.victimId } }),
    passkeys: await prisma.passkey.count({ where: { userId: t.victimId } }),
    audit: await prisma.auditLog.count(),
    events: await prisma.subscriptionEvent.count(),
    adminActions: await prisma.adminAction.count(),
  });
}

async function outcome(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
    return "proceeds";
  } catch (err) {
    const digest = (err as { digest?: unknown }).digest;
    if (typeof digest !== "string") throw err;
    if (digest === "NEXT_HTTP_ERROR_FALLBACK;404") return "notFound";
    const redirect = digest.match(/^NEXT_REDIRECT;[^;]*;([^;]*);/);
    if (redirect) return `redirect:${redirect[1]}`;
    throw err;
  }
}

it("covers at least the seven admin actions", () => {
  expect(EXPORTS).toEqual(expect.arrayContaining(Object.keys(ARGS)));
});

describe.each(EXPORTS)("admin action %s", (name) => {
  it.each(CASES)("%s -> %s", async (c, expected) => {
    const targets = await setup(c);
    const before = await snapshot(targets);
    const args = c === "listed with 2FA" ? ARGS[name](targets) : (ARGS[name]?.(targets) ?? []);

    const result = await outcome(() => actions[name](...args));

    expect(result).toBe(expected);
    if (expected === "proceeds") {
      expect(await snapshot(targets)).not.toBe(before);
    } else {
      expect(await snapshot(targets)).toBe(before);
    }
  });
});

describe("requireInstanceAdmin", () => {
  it.each(CASES)("%s -> %s", async (c, expected) => {
    await setup(c);
    expect(await outcome(() => requireInstanceAdmin())).toBe(expected);
  });

  // The session's active project requires 2FA and the session has no factor: the project's 2FA
  // error must not come before the 404 or the notice.
  it.each([
    ["not listed", "notFound"],
    ["listed without 2FA", "redirect:/admin/two-factor"],
  ] as const)("%s, active project requires 2FA -> %s", async (c, expected) => {
    const { userId, ...targets } = await setup(c);
    await prisma.member.create({
      data: { id: `mem_${nanoid(10)}`, organizationId: targets.orgId, userId, role: "owner" },
    });
    await prisma.organizationSettings.create({ data: { organizationId: targets.orgId, requireTwoFactor: true } });
    await prisma.session.updateMany({ where: { userId }, data: { activeOrganizationId: targets.orgId } });
    expect((await getRawSession())?.session.activeOrganizationId).toBe(targets.orgId);
    const before = await snapshot(targets);

    expect(await outcome(() => requireInstanceAdmin())).toBe(expected);
    for (const name of EXPORTS) {
      expect(await outcome(() => actions[name](...ARGS[name](targets)))).toBe(expected);
    }
    expect(await snapshot(targets)).toBe(before);
  });

  it("listed, second factor pending -> sign-in flow, no data", async () => {
    const { userId, ...targets } = await setup("listed without 2FA");
    // Has a factor, has not proven it on this session.
    await prisma.user.update({ where: { id: userId }, data: { twoFactorEnabled: true } });
    await prisma.twoFactor.create({ data: { id: nanoid(), userId, secret: "s", backupCodes: "b", verified: true } });
    const before = await snapshot(targets);

    expect(await outcome(() => requireInstanceAdmin())).toBe("redirect:/verify-2fa");
    for (const name of EXPORTS) {
      expect(await outcome(() => actions[name](...ARGS[name](targets)))).toBe("redirect:/verify-2fa");
    }
    expect(await snapshot(targets)).toBe(before);
  });
});

describe("listed admin address", () => {
  // Whoever signs up first would own the account the address's owner later verifies by mail.
  it("cannot be registered with a password", async () => {
    const listed = `boss_${nanoid(8).toLowerCase()}@example.com`;
    vi.stubEnv("INSTANCE_ADMIN_EMAILS", listed);

    await expect(
      auth.api.signUpEmail({ body: { email: listed.toUpperCase(), password: "correct-horse-battery-1", name: "A" } }),
    ).rejects.toMatchObject({ status: "FORBIDDEN" });

    expect(await prisma.user.count()).toBe(0);
    // Other addresses are unaffected.
    await signIn();
    expect(await prisma.user.count()).toBe(1);
  });
});

describe("locked account", () => {
  it("a session the lock left behind is refused and removed", async () => {
    const { userId } = await signIn();
    expect(await outcome(() => requireSession())).toBe("proceeds");

    // As after a lockUser whose session delete failed.
    await prisma.user.update({ where: { id: userId }, data: { disabledAt: new Date() } });

    expect(await outcome(() => requireSession())).toBe("redirect:/sign-in");
    expect(await prisma.session.count({ where: { userId } })).toBe(0);
  });
});
