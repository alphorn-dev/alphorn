/**
 * Membership audit rows: exactly one per successful change, whichever route it takes.
 *
 * Inventory (which route fires Better Auth's after-hook `securityAfter`, and who writes the row):
 *
 * | Entry point                                   | Better Auth path (securityAfter)      | Writer      | Action                 |
 * |-----------------------------------------------|---------------------------------------|-------------|------------------------|
 * | members-actions inviteMember                  | /organization/invite-member           | hook        | member.invite          |
 * | members-actions cancelInvitation              | /organization/cancel-invitation       | hook        | invitation.cancel      |
 * | members-actions removeMember                  | /organization/remove-member           | hook        | member.remove          |
 * | members-actions updateMemberRole              | /organization/update-member-role      | hook        | member.role.update     |
 * | members-actions transferOwnership             | none (one prisma.$transaction)        | action      | ownership.transfer     |
 * | members-actions createInviteLink              | none (prisma)                         | action      | invite_link.create     |
 * | members-actions revokeInviteLink              | none (prisma)                         | action      | invite_link.revoke     |
 * | members-actions getMembers/getInvitations/getInviteLinks | none (reads)               | -           | -                      |
 * | invite/[token] acceptInviteLink               | /organization/set-active (not audited)| action      | member.join            |
 * | accept-invitation/[id] acceptInvitation       | /organization/accept-invitation       | hook        | member.join            |
 * | profile leaveProject                          | none (/organization/leave is disabled) | action      | member.leave           |
 * | profile deleteAccount (shared projects)       | none (prisma.$transaction)            | action      | member.leave           |
 * | HTTP only (updateProjectName uses Prisma)     | /organization/update                  | hook        | project.rename / project.settings.update |
 *
 * The four hook-written members actions write nothing themselves: they call auth.api.*, which
 * runs the same hook pipeline as an HTTP request.
 */
import { nanoid } from "nanoid";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { clientCountry, clientIp } from "@pulseward/security/next";

const state = vi.hoisted(() => ({ headers: new Headers(), headerCalls: 0 }));
vi.mock("next/headers", () => ({
  headers: async () => {
    state.headerCalls++;
    return state.headers;
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
// Everything the app logs, to check the invited email never reaches it.
const logged = vi.hoisted(() => [] as string[]);
vi.mock("@/lib/logger", () => {
  const log = (...args: unknown[]) => void logged.push(JSON.stringify(args));
  const logger = { trace: log, debug: log, info: log, warn: log, error: log, fatal: log, child: () => logger };
  return { logger };
});

import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { security, requestContextFrom } from "@/lib/security";
import * as membersActions from "@/app/(dashboard)/settings/members-actions";
import { acceptInviteLink } from "@/app/(auth)/invite/[token]/actions";
import { acceptInvitation } from "@/app/(auth)/accept-invitation/[id]/actions";
import { deleteAccount, leaveProject } from "@/app/(dashboard)/profile/actions";

const PASSWORD = "correct-horse-battery-1";

/** Every mutating export of members-actions.ts, each covered below. */
const MEMBERS_MUTATING = [
  "inviteMember",
  "cancelInvitation",
  "removeMember",
  "updateMemberRole",
  "transferOwnership",
  "createInviteLink",
  "revokeInviteLink",
];
const MEMBERS_READ_ONLY = ["getMembers", "getInvitations", "getInviteLinks"];

/** Mutating server actions this task deliberately does not audit. */
const EXCLUDED = {
  "webhooks/github/actions.ts startGithubConnect": "only redirects to GitHub; the callback route writes github.connect",
  "messages/actions.ts resendDelivery": "message and delivery activity is a non-goal",
  "messages/actions.ts resendFailedDeliveries": "message and delivery activity is a non-goal",
  "messages/actions.ts sendTestMessage": "message and delivery activity is a non-goal",
  "profile/actions.ts requestEmailChange": "account-level, Pulseward only",
  "profile/actions.ts confirmPasswordForPasskey": "account-level, Pulseward only",
  "profile/actions.ts signOutOtherSessions": "account-level, Pulseward only",
};

type User = { userId: string; email: string; name: string; headers: Headers };

async function signUp(): Promise<User> {
  const email = `u_${nanoid(8).toLowerCase()}@example.com`;
  const name = `User ${nanoid(4)}`;
  const { headers, response } = await auth.api.signUpEmail({
    body: { email, password: PASSWORD, name },
    returnHeaders: true,
  });
  return {
    userId: response.user.id,
    email,
    name,
    headers: new Headers({
      cookie: headers.getSetCookie().map((c) => c.split(";")[0]).join("; "),
      "user-agent": "vitest",
      "x-forwarded-for": "203.0.113.7",
      "x-pathname": "/settings",
    }),
  };
}

/** A project owned by a fresh user (active on their session), plus one more member. */
async function project(role: "member" | "admin" = "member") {
  const owner = await signUp();
  const org = await auth.api.createOrganization({
    body: { name: "P", slug: `p-${nanoid(8).toLowerCase()}` },
    headers: owner.headers,
  });
  const orgId = org!.id;
  const other = await signUp();
  const memberId = nanoid();
  await prisma.member.create({ data: { id: memberId, organizationId: orgId, userId: other.userId, role } });
  await auth.api.setActiveOrganization({ body: { organizationId: orgId }, headers: other.headers });
  state.headers = owner.headers;
  return { orgId, owner, other, memberId };
}

async function invite(orgId: string, owner: User, email: string) {
  return (await auth.api.createInvitation({
    headers: owner.headers,
    body: { organizationId: orgId, email, role: "member" },
  })) as { id: string };
}

/** The rows `fn` added to the project's log. */
async function newRows(orgId: string, fn: () => Promise<unknown>) {
  const before = new Set((await prisma.auditLog.findMany({ where: { organizationId: orgId } })).map((r) => r.id));
  await fn();
  return (await prisma.auditLog.findMany({ where: { organizationId: orgId }, orderBy: { id: "asc" } })).filter(
    (r) => !before.has(r.id),
  );
}

async function oneRow(orgId: string, fn: () => Promise<unknown>) {
  const rows = await newRows(orgId, fn);
  expect(rows.map((r) => r.action)).toHaveLength(1);
  return rows[0];
}

const hookFields = (h: Headers, path: string) => ({
  ip: clientIp(h, security.clientIp),
  country: clientCountry(h, security.country),
  userAgent: "vitest",
  route: `/api/auth/organization/${path}`,
});

let adminAction: ReturnType<typeof vi.spyOn>;
let accessDenied: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.restoreAllMocks();
  adminAction = vi.spyOn(security, "adminAction");
  accessDenied = vi.spyOn(security, "accessDenied");
  logged.length = 0;
  state.headerCalls = 0;
});

describe("members-actions.ts coverage", () => {
  it("lists every export explicitly", () => {
    expect(Object.keys(membersActions).sort()).toEqual([...MEMBERS_MUTATING, ...MEMBERS_READ_ONLY].sort());
  });

  it("names the excluded mutating actions, and they exist", async () => {
    const modules: Record<string, Record<string, unknown>> = {
      "webhooks/github/actions.ts": await import("@/app/(dashboard)/webhooks/github/actions"),
      "messages/actions.ts": await import("@/app/(dashboard)/messages/actions"),
      "profile/actions.ts": await import("@/app/(dashboard)/profile/actions"),
    };
    for (const key of Object.keys(EXCLUDED)) {
      const [file, name] = key.split(" ");
      expect(typeof modules[file][name], key).toBe("function");
    }
  });
});

describe("Better Auth endpoints (the HTTP route) write exactly one row through the hook", () => {
  it("createInvitation -> member.invite with the email as the target name only, never in logs or Pulseward", async () => {
    const { orgId, owner } = await project();
    const email = `invitee_${nanoid(6).toLowerCase()}@example.com`;
    let id = "";
    const row = await oneRow(orgId, async () => (id = (await invite(orgId, owner, email)).id));
    expect(row).toMatchObject({
      actorType: "user",
      actorUserId: owner.userId,
      action: "member.invite",
      targetType: "invitation",
      targetId: id,
      targetName: email,
      metadata: { role: "member" },
      ip: hookFields(owner.headers, "invite-member").ip ?? null,
    });
    expect(row.metadata).toEqual({ role: "member" });
    expect(state.headerCalls).toBe(0); // the hook passes its own request context
    expect(adminAction).toHaveBeenCalledTimes(1);
    expect(adminAction).toHaveBeenCalledWith({
      userId: owner.userId,
      ...hookFields(owner.headers, "invite-member"),
      action: "invite-member",
      target: `organization:${orgId}`,
      severity: "medium",
      attributes: { role: "member" },
    });
    expect(JSON.stringify(adminAction.mock.calls)).not.toContain(email);
    expect(logged.join("\n")).not.toContain(email);
  });

  it("cancelInvitation -> invitation.cancel", async () => {
    const { orgId, owner } = await project();
    const { id } = await invite(orgId, owner, "x@example.com");
    adminAction.mockClear();
    const row = await oneRow(orgId, () =>
      auth.api.cancelInvitation({ headers: owner.headers, body: { invitationId: id } }),
    );
    expect(row).toMatchObject({ actorUserId: owner.userId, action: "invitation.cancel", targetType: "invitation", targetId: id });
    expect(adminAction).toHaveBeenCalledTimes(1);
    expect(adminAction).toHaveBeenCalledWith({
      userId: owner.userId,
      ...hookFields(owner.headers, "cancel-invitation"),
      action: "cancel-invitation",
      target: "organization:active",
      severity: "medium",
      attributes: undefined,
    });
  });

  it("removeMember -> member.remove", async () => {
    const { orgId, owner, other, memberId } = await project();
    const row = await oneRow(orgId, () =>
      auth.api.removeMember({ headers: owner.headers, body: { organizationId: orgId, memberIdOrEmail: memberId } }),
    );
    expect(row).toMatchObject({
      actorUserId: owner.userId,
      action: "member.remove",
      targetType: "user",
      targetId: other.userId,
      targetName: other.name,
      metadata: { role: "member" },
    });
    expect(state.headerCalls).toBe(0);
    expect(adminAction).toHaveBeenCalledWith({
      userId: owner.userId,
      ...hookFields(owner.headers, "remove-member"),
      action: "remove-member",
      target: `organization:${orgId}`,
      severity: "medium",
      attributes: undefined,
    });
  });

  it("updateMemberRole -> member.role.update, Pulseward high only for owner", async () => {
    const { orgId, owner, other, memberId } = await project();
    const row = await oneRow(orgId, () =>
      auth.api.updateMemberRole({ headers: owner.headers, body: { organizationId: orgId, memberId, role: "admin" } }),
    );
    expect(row).toMatchObject({
      actorUserId: owner.userId,
      action: "member.role.update",
      targetType: "user",
      targetId: other.userId,
      metadata: { from: "member", to: "admin" },
    });
    expect(adminAction).toHaveBeenLastCalledWith({
      userId: owner.userId,
      ...hookFields(owner.headers, "update-member-role"),
      action: "update-member-role",
      target: `organization:${orgId}`,
      severity: "medium",
      attributes: { role: "admin" },
    });

    await oneRow(orgId, () =>
      auth.api.updateMemberRole({ headers: owner.headers, body: { organizationId: orgId, memberId, role: "owner" } }),
    );
    expect(adminAction).toHaveBeenLastCalledWith(expect.objectContaining({ severity: "high", attributes: { role: "owner" } }));
    expect(adminAction).toHaveBeenCalledTimes(2);
  });

  it("acceptInvitation -> member.join by the invitee", async () => {
    const { orgId, owner } = await project();
    const invitee = await signUp();
    const { id } = await invite(orgId, owner, invitee.email);
    const row = await oneRow(orgId, () =>
      auth.api.acceptInvitation({ headers: invitee.headers, body: { invitationId: id } }),
    );
    expect(row).toMatchObject({
      actorUserId: invitee.userId,
      action: "member.join",
      targetType: "user",
      targetId: invitee.userId,
      metadata: { via: "invitation", role: "member" },
    });
    expect(state.headerCalls).toBe(0);
  });

  it("leaveProject -> member.leave", async () => {
    const { orgId, other } = await project();
    // An owner stays: the project would be left without one.
    expect(await leaveProject(orgId)).toMatchObject({ ok: false });
    state.headers = other.headers;
    const row = await oneRow(orgId, () => leaveProject(orgId));
    expect(row).toMatchObject({
      actorUserId: other.userId,
      action: "member.leave",
      targetType: "user",
      targetId: other.userId,
      metadata: { role: "member" },
    });
  });

  it("deleteAccount -> member.leave in every shared project, with the name kept on the row", async () => {
    const { orgId, other } = await project("admin");
    state.headers = other.headers;
    const row = await oneRow(orgId, async () =>
      expect(await deleteAccount(PASSWORD)).toEqual({ ok: true, data: { ok: true } }),
    );
    // The account is gone, so the row cannot link to it: the name lives on the target.
    expect(row).toMatchObject({
      actorType: "user",
      actorUserId: null,
      action: "member.leave",
      targetType: "user",
      targetId: other.userId,
      targetName: other.name,
      metadata: { role: "admin" },
    });
    expect(logged.join("\n")).not.toContain("Audit log insert failed");
  });

  it("updateOrganization -> project.rename with the name, project.settings.update for other fields", async () => {
    const { orgId, owner } = await project();
    const rename = await oneRow(orgId, () =>
      auth.api.updateOrganization({ headers: owner.headers, body: { organizationId: orgId, data: { name: "Renamed" } } }),
    );
    expect(rename).toMatchObject({
      actorUserId: owner.userId,
      action: "project.rename",
      targetType: "project",
      targetId: orgId,
      metadata: { from: "P", to: "Renamed" },
    });

    const slug = `s-${nanoid(8).toLowerCase()}`;
    const settings = await oneRow(orgId, () =>
      auth.api.updateOrganization({ headers: owner.headers, body: { organizationId: orgId, data: { slug } } }),
    );
    expect(settings).toMatchObject({ action: "project.settings.update", metadata: { changed: ["slug"] } });
    expect(JSON.stringify(settings)).not.toContain(slug);
  });

  it("updateOrganization: unknown body keys never reach the log, and the name limit holds", async () => {
    const { orgId, owner } = await project();
    const update = (data: Record<string, unknown>) =>
      auth.api.updateOrganization({ headers: owner.headers, body: { organizationId: orgId, data } as never });

    const row = await oneRow(orgId, () => update({ logo: "https://example.com/l.png", injected: "x", ["k".repeat(500)]: 1 }));
    expect(row).toMatchObject({ action: "project.settings.update", metadata: { changed: ["logo"] } });

    expect(await newRows(orgId, () => expect(update({ name: "n".repeat(101) })).rejects.toMatchObject({ status: "BAD_REQUEST" }))).toEqual([]);
    expect((await prisma.organization.findUniqueOrThrow({ where: { id: orgId } })).name).toBe("P");
  });

  it("a forbidden or failed call writes nothing; the 403 still reports access denied", async () => {
    const { orgId, other } = await project("member");
    expect(
      await newRows(orgId, () =>
        auth.api
          .createInvitation({ headers: other.headers, body: { organizationId: orgId, email: "y@example.com", role: "member" } })
          .catch(() => null),
      ),
    ).toEqual([]);
    expect(
      await newRows(orgId, () =>
        auth.api
          .updateOrganization({ headers: other.headers, body: { organizationId: orgId, data: { name: "Nope" } } })
          .catch(() => null),
      ),
    ).toEqual([]);
    expect(adminAction).not.toHaveBeenCalled();
    expect(accessDenied).toHaveBeenCalledWith(
      expect.objectContaining({ userId: other.userId, permission: "/organization/invite-member" }),
    );
  });
});

describe("server actions write exactly one row", () => {
  it("inviteMember", async () => {
    const { orgId, owner } = await project();
    const row = await oneRow(orgId, async () =>
      expect(await membersActions.inviteMember("new@example.com", "admin")).toEqual({ ok: true }),
    );
    expect(row).toMatchObject({ actorUserId: owner.userId, action: "member.invite", targetName: "new@example.com", metadata: { role: "admin" } });
  });

  it("cancelInvitation", async () => {
    const { orgId, owner } = await project();
    const { id } = await invite(orgId, owner, "c@example.com");
    const row = await oneRow(orgId, async () => expect(await membersActions.cancelInvitation(id)).toEqual({ ok: true }));
    expect(row).toMatchObject({ action: "invitation.cancel", targetId: id });
  });

  it("removeMember", async () => {
    const { orgId, other, memberId } = await project();
    const row = await oneRow(orgId, async () => expect(await membersActions.removeMember(memberId)).toEqual({ ok: true }));
    expect(row).toMatchObject({ action: "member.remove", targetId: other.userId });
  });

  it("updateMemberRole", async () => {
    const { orgId, other, memberId } = await project();
    const row = await oneRow(orgId, async () =>
      expect(await membersActions.updateMemberRole(memberId, "admin")).toEqual({ ok: true }),
    );
    expect(row).toMatchObject({ action: "member.role.update", targetId: other.userId, metadata: { from: "member", to: "admin" } });
  });

  it("transferOwnership: one transaction, one ownership.transfer row (high), no role rows", async () => {
    const { orgId, owner, other, memberId } = await project("admin");
    const tx = vi.spyOn(prisma, "$transaction");
    const row = await oneRow(orgId, async () =>
      expect(await membersActions.transferOwnership(memberId)).toEqual({ ok: true }),
    );
    expect(tx).toHaveBeenCalledTimes(1);
    expect(row).toMatchObject({
      actorUserId: owner.userId,
      action: "ownership.transfer",
      targetType: "user",
      targetId: other.userId,
      targetName: other.name,
    });
    const roles = await prisma.member.findMany({ where: { organizationId: orgId }, select: { userId: true, role: true } });
    expect(Object.fromEntries(roles.map((m) => [m.userId, m.role]))).toEqual({
      [owner.userId]: "admin",
      [other.userId]: "owner",
    });
    expect(adminAction).toHaveBeenCalledTimes(1);
    // Pulseward keeps the legacy "someone became owner" event.
    expect(adminAction).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: owner.userId,
        action: "update-member-role",
        target: `organization:${orgId}`,
        severity: "high",
        attributes: { role: "owner" },
      }),
    );
  });

  it("createInviteLink and revokeInviteLink, Pulseward payload as before", async () => {
    const { orgId, owner } = await project();
    const created = await oneRow(orgId, async () => expect((await membersActions.createInviteLink("member")).ok).toBe(true));
    const link = await prisma.inviteLink.findFirstOrThrow({ where: { organizationId: orgId } });
    expect(created).toMatchObject({
      actorUserId: owner.userId,
      action: "invite_link.create",
      targetType: "invite_link",
      targetId: link.id,
      metadata: { role: "member" },
    });
    expect(JSON.stringify(created)).not.toContain(link.token);
    const ctx = requestContextFrom(owner.headers);
    expect(adminAction).toHaveBeenCalledWith({
      userId: owner.userId,
      action: "invite_link.create",
      target: `organization:${orgId}`,
      severity: undefined,
      attributes: undefined,
      ...ctx,
    });

    const revoked = await oneRow(orgId, async () => expect(await membersActions.revokeInviteLink(link.id)).toEqual({ ok: true }));
    expect(revoked).toMatchObject({ action: "invite_link.revoke", targetId: link.id });
    expect(adminAction).toHaveBeenLastCalledWith({
      userId: owner.userId,
      action: "invite_link.revoke",
      target: `organization:${orgId}`,
      severity: undefined,
      attributes: undefined,
      ...ctx,
    });
    expect(adminAction).toHaveBeenCalledTimes(2);
  });

  it("acceptInviteLink writes member.join only when a member was created", async () => {
    const { orgId, owner } = await project();
    unwrapOk(await membersActions.createInviteLink("admin"));
    const { token } = await prisma.inviteLink.findFirstOrThrow({ where: { organizationId: orgId } });
    const joiner = await signUp();
    state.headers = joiner.headers;
    const row = await oneRow(orgId, async () => expect(await acceptInviteLink(token)).toEqual({ ok: true, data: { needs2FA: false } }));
    expect(row).toMatchObject({
      actorUserId: joiner.userId,
      action: "member.join",
      targetType: "user",
      targetId: joiner.userId,
      metadata: { via: "invite_link", role: "admin" },
    });

    // An existing member opens a second link: nobody joined, and the link stays usable.
    state.headers = owner.headers;
    unwrapOk(await membersActions.createInviteLink("member"));
    const second = await prisma.inviteLink.findFirstOrThrow({ where: { organizationId: orgId, usedAt: null } });
    state.headers = joiner.headers;
    expect(await newRows(orgId, async () => expect(await acceptInviteLink(second.token)).toEqual({ ok: true, data: { needs2FA: false } }))).toEqual([]);
    expect((await prisma.inviteLink.findUniqueOrThrow({ where: { id: second.id } })).usedAt).toBeNull();
  });

  it("an invite link or invitation from an account locked since is refused", async () => {
    const { orgId, owner } = await project();
    unwrapOk(await membersActions.createInviteLink("admin"));
    const { token } = await prisma.inviteLink.findFirstOrThrow({ where: { organizationId: orgId } });
    const joiner = await signUp();
    const { id } = await invite(orgId, owner, joiner.email);
    await prisma.user.update({ where: { id: owner.userId }, data: { disabledAt: new Date() } });

    state.headers = joiner.headers;
    expect(await acceptInviteLink(token)).toEqual({ ok: false, error: "Invite link is no longer valid" });
    await expect(
      auth.api.acceptInvitation({ headers: joiner.headers, body: { invitationId: id } }),
    ).rejects.toMatchObject({ status: "FORBIDDEN" });
    expect(await prisma.member.count({ where: { organizationId: orgId, userId: joiner.userId } })).toBe(0);

    // Unlocked again, both work as before.
    await prisma.user.update({ where: { id: owner.userId }, data: { disabledAt: null } });
    expect(await acceptInviteLink(token)).toEqual({ ok: true, data: { needs2FA: false } });
  });

  it("acceptInvitation (accept-invitation/[id], no source edit) writes one member.join via the hook", async () => {
    const { orgId, owner } = await project();
    const invitee = await signUp();
    const { id } = await invite(orgId, owner, invitee.email);
    state.headers = invitee.headers;
    const row = await oneRow(orgId, async () => expect(await acceptInvitation(id)).toEqual({ ok: true, data: { needs2FA: false } }));
    expect(row).toMatchObject({ actorUserId: invitee.userId, action: "member.join", metadata: { via: "invitation" } });
  });

  it("refused or invalid calls write nothing", async () => {
    const { orgId, other, memberId } = await project("admin");
    expect(await newRows(orgId, async () => expect((await membersActions.inviteMember("nope", "member")).ok).toBe(false))).toEqual([]);
    expect(await newRows(orgId, async () => expect((await membersActions.removeMember(nanoid())).ok).toBe(false))).toEqual([]);
    expect(await newRows(orgId, async () => expect((await membersActions.updateMemberRole(memberId, "owner")).ok).toBe(false))).toEqual([]);
    expect(await newRows(orgId, async () => expect((await membersActions.revokeInviteLink(nanoid())).ok).toBe(false))).toEqual([]);

    // An admin may not transfer ownership.
    state.headers = other.headers;
    const ownerMember = await prisma.member.findFirstOrThrow({ where: { organizationId: orgId, role: "owner" } });
    expect(await newRows(orgId, async () => expect((await membersActions.transferOwnership(ownerMember.id)).ok).toBe(false))).toEqual([]);
    expect(adminAction).not.toHaveBeenCalled();
  });
});

function unwrapOk(r: { ok: boolean }) {
  expect(r.ok).toBe(true);
}
