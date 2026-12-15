import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const model = () => ({
    findFirst: vi.fn(),
    findUnique: vi.fn(),
    count: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    upsert: vi.fn(),
    delete: vi.fn(),
    updateMany: vi.fn(),
  });
  return {
    prisma: {
      channel: model(),
      member: model(),
      invitation: model(),
      inviteLink: model(),
      organization: model(),
      organizationSettings: model(),
      $transaction: vi.fn(),
    },
    authApi: {
      createInvitation: vi.fn(),
      removeMember: vi.fn(),
      cancelInvitation: vi.fn(),
      updateMemberRole: vi.fn(),
      setActiveOrganization: vi.fn(),
      acceptInvitation: vi.fn(),
    },
  };
});

vi.mock("@/lib/db", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/auth", () => ({ auth: { api: mocks.authApi } }));
vi.mock("@/lib/auth/server", () => {
  const session = { user: { id: "u1" }, session: { activeOrganizationId: "org1" } };
  return {
    requireSession: vi.fn(async () => session),
    requireOrgSession: vi.fn(async () => ({ session, orgId: "org1" })),
    requireAdminOrOwner: vi.fn(async () => ({ session, orgId: "org1", role: "owner" })),
    currentUserOrgs2FAGap: vi.fn(async () => []),
    currentUserSatisfies2FA: vi.fn(async () => true),
  };
});
vi.mock("@/lib/security", () => ({
  requestContext: vi.fn(async () => ({})),
  security: { accessDenied: vi.fn(), tokenInvalid: vi.fn() },
}));
vi.mock("@/lib/audit", () => ({ recordAudit: vi.fn() }));
vi.mock("@/lib/billing/subscription", () => ({ hasLiveSubscription: vi.fn(async () => false) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: vi.fn(async () => new Headers()) }));

import { APIError } from "better-auth/api";
import { updateOrgSettings, updateRequireTwoFactor } from "@/app/(dashboard)/settings/actions";
import {
  cancelInvitation,
  createInviteLink,
  inviteMember,
  removeMember,
  revokeInviteLink,
  transferOwnership,
  updateMemberRole,
} from "@/app/(dashboard)/settings/members-actions";
import { acceptInviteLink } from "@/app/(auth)/invite/[token]/actions";
import { acceptInvitation } from "@/app/(auth)/accept-invitation/[id]/actions";

const badIds = [{ not: "" }, undefined, ""] as unknown as string[];

function expectNothingReached() {
  for (const m of Object.values(mocks.prisma)) {
    if (typeof m === "function") expect(m).not.toHaveBeenCalled();
    else for (const fn of Object.values(m)) expect(fn).not.toHaveBeenCalled();
  }
  for (const fn of Object.values(mocks.authApi)) expect(fn).not.toHaveBeenCalled();
}

beforeEach(() => vi.clearAllMocks());

describe("settings actions reject malformed arguments", () => {
  it.each(badIds)("member actions with id %j", async (id) => {
    expect(await removeMember(id)).toMatchObject({ ok: false });
    expect(await cancelInvitation(id)).toMatchObject({ ok: false });
    expect(await updateMemberRole(id, "member")).toMatchObject({ ok: false });
    expect(await transferOwnership(id)).toMatchObject({ ok: false });
    expect(await revokeInviteLink(id)).toMatchObject({ ok: false });
    expect(await updateOrgSettings({ failureNotificationChannelId: id })).toMatchObject({ ok: false });
    expect(await acceptInviteLink(id)).toMatchObject({ ok: false });
    expect(await acceptInvitation(id)).toMatchObject({ ok: false });
    expectNothingReached();
  });

  it("rejects bad roles, emails and booleans", async () => {
    expect(await inviteMember("a@example.com", "owner")).toEqual({ ok: false, error: "Invalid role" });
    expect(await inviteMember({ not: "" } as unknown as string, "member")).toMatchObject({ ok: false });
    expect(await createInviteLink("owner")).toEqual({ ok: false, error: "Invalid role" });
    expect(await updateRequireTwoFactor("yes" as unknown as boolean)).toMatchObject({ ok: false });
    expectNothingReached();
  });
});

describe("settings actions use the scoped row and return readable errors", () => {
  it("removeMember passes the looked-up member id to Better Auth", async () => {
    mocks.prisma.member.findFirst.mockResolvedValue({ id: "m-db", role: "member" });
    expect(await removeMember("m-db")).toEqual({ ok: true, data: undefined });
    expect(mocks.authApi.removeMember).toHaveBeenCalledWith(
      expect.objectContaining({ body: { organizationId: "org1", memberIdOrEmail: "m-db" } }),
    );
  });

  it("returns a missing member as an error instead of throwing", async () => {
    mocks.prisma.member.findFirst.mockResolvedValue(null);
    expect(await updateMemberRole("m1", "admin")).toEqual({ ok: false, error: "Member not found" });
  });

  it("returns Better Auth 4xx messages, rethrows 5xx", async () => {
    mocks.authApi.createInvitation.mockRejectedValueOnce(
      new APIError("BAD_REQUEST", { message: "User is already a member of this organization" }),
    );
    expect(await inviteMember("a@example.com", "member")).toEqual({
      ok: false,
      error: "User is already a member of this organization",
    });

    mocks.authApi.createInvitation.mockRejectedValueOnce(new APIError("INTERNAL_SERVER_ERROR", { message: "db down" }));
    await expect(inviteMember("a@example.com", "member")).rejects.toThrow("db down");
  });

  it("returns an expired invite link as an error", async () => {
    mocks.prisma.inviteLink.findUnique.mockResolvedValue({
      id: "l1",
      usedAt: null,
      expiresAt: new Date(Date.now() - 1000),
      role: "member",
    });
    expect(await acceptInviteLink("tok")).toEqual({ ok: false, error: "Invite link has expired" });
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });
});
