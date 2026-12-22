import { nanoid } from "nanoid";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db";

const auth = vi.hoisted(() => ({
  userId: "",
  hasPassword: false,
  secondFactorAt: null as Date | null,
  headers: new Headers(),
}));
vi.mock("next/headers", () => ({ headers: async () => auth.headers }));
vi.mock("@/lib/auth/server", () => ({
  requireSession: async () => ({
    user: { id: auth.userId },
    session: { id: "s", secondFactorAt: auth.secondFactorAt },
  }),
  currentUserHasPassword: async () => auth.hasPassword,
}));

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

import { auth as betterAuth } from "@/lib/auth";
import { deleteAccount } from "@/app/(dashboard)/profile/actions";

beforeEach(() => {
  auth.hasPassword = false;
  auth.secondFactorAt = null;
  auth.headers = new Headers();
  purge.during = async () => {};
  purge.calls = [];
});

async function createUser() {
  const id = `usr_${nanoid(10)}`;
  await prisma.user.create({ data: { id, email: `${id}@example.com`, name: "U" } });
  return id;
}

async function createOrg(name: string, members: [string, string][]) {
  const id = `org_${nanoid(10)}`;
  await prisma.organization.create({ data: { id, name } });
  for (const [userId, role] of members) {
    await prisma.member.create({ data: { id: `mem_${nanoid(10)}`, organizationId: id, userId, role } });
  }
  return id;
}

describe("deleteAccount", () => {
  it("refuses while the user is the only owner of a shared project", async () => {
    const owner = await createUser();
    const other = await createUser();
    await createOrg("Shared Project", [[owner, "owner"], [other, "member"]]);
    auth.userId = owner;

    expect(await deleteAccount()).toEqual({
      ok: false,
      error: "Transfer ownership of Shared Project before deleting your account.",
    });
    expect(await prisma.user.findUnique({ where: { id: owner } })).not.toBeNull();
  });

  it("still deletes sole-member projects and projects with another owner", async () => {
    const owner = await createUser();
    const coOwner = await createUser();
    const solo = await createOrg("Solo", [[owner, "owner"]]);
    const shared = await createOrg("Co-owned", [[owner, "owner"], [coOwner, "owner"]]);
    auth.userId = owner;

    expect(await deleteAccount()).toEqual({ ok: true, data: { ok: true } });

    expect(await prisma.user.findUnique({ where: { id: owner } })).toBeNull();
    expect(await prisma.organization.findUnique({ where: { id: solo } })).toBeNull();
    expect(await prisma.organization.findUnique({ where: { id: shared } })).not.toBeNull();
  });
});

describe("deleteAccount purges messages before the final delete", () => {
  async function addMessages(orgId: string) {
    const id = `wh_${nanoid(10)}`;
    await prisma.webhook.create({
      data: { id, name: "w", apiKeyHash: nanoid(), apiKeyPrefix: "alp_test", publicId: nanoid(12), organizationId: orgId },
    });
    await prisma.message.createMany({
      data: [1, 2].map(() => ({ webhookId: id, organizationId: orgId, message: "m", createdAt: new Date(Date.now() - 1000) })),
    });
  }
  const messages = (organizationId: string) => prisma.message.count({ where: { organizationId } });

  it("empties the sole-member project only, with no open way to join it", async () => {
    const owner = await createUser();
    const other = await createUser();
    const solo = await createOrg("Solo", [[owner, "owner"]]);
    const shared = await createOrg("Shared", [[owner, "member"], [other, "owner"]]);
    for (const organizationId of [solo, shared]) {
      await addMessages(organizationId);
      await prisma.inviteLink.create({ data: { token: nanoid(), organizationId, createdByUserId: other, expiresAt: new Date(Date.now() + 60_000) } });
      await prisma.invitation.create({
        data: { id: nanoid(), organizationId, inviterId: other, email: "x@example.com", status: "pending", expiresAt: new Date(Date.now() + 60_000) },
      });
    }
    let during: unknown;
    purge.during = async () => {
      during = {
        messages: await messages(solo),
        project: await prisma.organization.count({ where: { id: solo } }),
        links: await prisma.inviteLink.count({ where: { organizationId: solo } }),
        invitations: await prisma.invitation.count({ where: { organizationId: solo } }),
      };
    };
    auth.userId = owner;

    expect(await deleteAccount()).toEqual({ ok: true, data: { ok: true } });
    expect(purge.calls).toEqual([[solo]]);
    expect(during).toEqual({ messages: 0, project: 1, links: 0, invitations: 0 });
    expect(await prisma.organization.count({ where: { id: solo } })).toBe(0);
    expect(await messages(shared)).toBe(2);
    expect(await prisma.inviteLink.count({ where: { organizationId: shared } })).toBe(1);
    expect(await prisma.invitation.count({ where: { organizationId: shared } })).toBe(1);
  });

  it("purges nothing while a guard refuses", async () => {
    const owner = await createUser();
    const other = await createUser();
    const solo = await createOrg("Solo", [[owner, "owner"]]);
    await addMessages(solo);
    auth.userId = owner;

    const shared = await createOrg("Shared", [[owner, "owner"], [other, "member"]]);
    expect(await deleteAccount()).toMatchObject({ ok: false });
    await prisma.organization.delete({ where: { id: shared } });

    await prisma.subscription.update({ where: { organizationId: solo }, data: { plan: "pro", paddleSubscriptionId: `sub_${solo}` } });
    expect(await deleteAccount()).toMatchObject({ ok: false });

    expect(purge.calls).toEqual([]);
    expect(await messages(solo)).toBe(2);
  });

  it("refuses instead of leaving an ownerless project when someone joined during the purge", async () => {
    const owner = await createUser();
    const other = await createUser();
    const solo = await createOrg("Solo", [[owner, "owner"]]);
    purge.during = async () => {
      await prisma.member.create({ data: { id: nanoid(), organizationId: solo, userId: other, role: "member" } });
    };
    auth.userId = owner;

    expect(await deleteAccount()).toEqual({ ok: false, error: "Transfer ownership of Solo before deleting your account." });
    expect(await prisma.user.count({ where: { id: owner } })).toBe(1);
    expect(await prisma.organization.count({ where: { id: solo } })).toBe(1);
  });
});

describe("deleteAccount re-authentication", () => {
  const PASSWORD = "correct-horse-battery-1";

  async function passwordUser() {
    const { headers, response } = await betterAuth.api.signUpEmail({
      body: { email: `u_${nanoid(8).toLowerCase()}@example.com`, password: PASSWORD, name: "U" },
      returnHeaders: true,
    });
    auth.headers = new Headers({
      cookie: headers.getSetCookie().map((c) => c.split(";")[0]).join("; "),
    });
    auth.userId = response.user.id;
    auth.hasPassword = true;
    return response.user.id;
  }

  async function addTotp(userId: string) {
    await prisma.user.update({ where: { id: userId }, data: { twoFactorEnabled: true } });
    await prisma.twoFactor.create({
      data: { id: nanoid(), userId, secret: "s", backupCodes: "b", verified: true },
    });
    // Proven at sign-in long ago: the session isn't pending, but the proof isn't recent.
    await prisma.session.updateMany({ where: { userId }, data: { secondFactorAt: new Date(0) } });
  }

  it("needs the password of a password user", async () => {
    const id = await passwordUser();
    expect(await deleteAccount("wrong-password")).toEqual({ ok: true, data: { ok: false, reason: "invalid_password" } });
    expect(await deleteAccount()).toEqual({ ok: true, data: { ok: false, reason: "invalid_password" } });
    expect(await prisma.user.findUnique({ where: { id } })).not.toBeNull();

    expect(await deleteAccount(PASSWORD)).toEqual({ ok: true, data: { ok: true } });
    expect(await prisma.user.findUnique({ where: { id } })).toBeNull();
  });

  it("needs a second factor proven within the last minutes when the user has one", async () => {
    const id = await passwordUser();
    await addTotp(id);

    expect(await deleteAccount(PASSWORD)).toEqual({ ok: true, data: { ok: false, reason: "second_factor_required" } });
    auth.secondFactorAt = new Date(Date.now() - 10 * 60_000);
    expect(await deleteAccount(PASSWORD)).toEqual({ ok: true, data: { ok: false, reason: "second_factor_required" } });
    expect(await prisma.user.findUnique({ where: { id } })).not.toBeNull();

    auth.secondFactorAt = new Date();
    expect(await deleteAccount(PASSWORD)).toEqual({ ok: true, data: { ok: true } });
    expect(await prisma.user.findUnique({ where: { id } })).toBeNull();
  });

  it("needs nothing extra for an SSO-only user without a second factor", async () => {
    const id = await createUser();
    auth.userId = id;
    expect(await deleteAccount()).toEqual({ ok: true, data: { ok: true } });
    expect(await prisma.user.findUnique({ where: { id } })).toBeNull();
  });
});
