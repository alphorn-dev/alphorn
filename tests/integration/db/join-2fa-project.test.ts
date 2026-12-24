import { nanoid } from "nanoid";
import { describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock("next/headers", () => ({ headers: async () => state.headers }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { acceptInviteLink } from "@/app/(auth)/invite/[token]/actions";
import { acceptInvitation } from "@/app/(auth)/accept-invitation/[id]/actions";
import { deleteProject } from "@/app/(dashboard)/settings/actions";

const PASSWORD = "correct-horse-battery-1";

async function signUp() {
  const email = `u_${nanoid(8).toLowerCase()}@example.com`;
  const { headers, response } = await auth.api.signUpEmail({
    body: { email, password: PASSWORD, name: "U" },
    returnHeaders: true,
  });
  return {
    email,
    userId: response.user.id,
    headers: new Headers({ cookie: headers.getSetCookie().map((c) => c.split(";")[0]).join("; ") }),
  };
}

async function project(headers: Headers, requireTwoFactor: boolean) {
  const org = await auth.api.createOrganization({ body: { name: "P", slug: `p-${nanoid(8).toLowerCase()}` }, headers });
  if (requireTwoFactor) {
    await prisma.organizationSettings.create({ data: { organizationId: org!.id, requireTwoFactor } });
  }
  return org!.id;
}

describe("a user without a second factor and a project that requires one", () => {
  it("joins through an invite link and is told what is missing", async () => {
    const owner = await signUp();
    const orgId = await project(owner.headers, true);
    const token = nanoid();
    await prisma.inviteLink.create({
      data: { token, organizationId: orgId, role: "member", createdByUserId: owner.userId, expiresAt: new Date(Date.now() + 60_000) },
    });
    const joiner = await signUp();
    state.headers = joiner.headers;

    expect(await acceptInviteLink(token)).toEqual({ ok: true, data: { needs2FA: true } });
    expect(await prisma.member.count({ where: { organizationId: orgId, userId: joiner.userId } })).toBe(1);
  });

  it("joins through an email invitation", async () => {
    const owner = await signUp();
    const orgId = await project(owner.headers, false);
    const joiner = await signUp();
    const { id } = (await auth.api.createInvitation({
      headers: owner.headers,
      body: { organizationId: orgId, email: joiner.email, role: "member" },
    })) as { id: string };
    await prisma.organizationSettings.create({ data: { organizationId: orgId, requireTwoFactor: true } });
    state.headers = joiner.headers;

    expect(await acceptInvitation(id)).toEqual({ ok: true, data: { needs2FA: true } });
    expect(await prisma.member.count({ where: { organizationId: orgId, userId: joiner.userId } })).toBe(1);
  });

  it("can delete another project of theirs without an error", async () => {
    const user = await signUp();
    await project(user.headers, true); // the oldest one, which cannot be opened
    const orgId = await project(user.headers, false);
    state.headers = user.headers;
    await prisma.session.updateMany({ where: { userId: user.userId }, data: { activeOrganizationId: orgId } });

    expect(await deleteProject()).toMatchObject({ ok: true });
    expect(await prisma.organization.count({ where: { id: orgId } })).toBe(0);
  });
});
