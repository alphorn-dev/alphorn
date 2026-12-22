import { describe, expect, it } from "vitest";
import { nanoid } from "nanoid";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";

// Sign up a credential user and return a Headers object carrying its session
// cookie, so subsequent auth.api calls run as that user. We replay the real
// Set-Cookie from sign-up because Better Auth signs the session cookie.
async function signUp(email: string): Promise<{ userId: string; headers: Headers }> {
  const res = await auth.api.signUpEmail({
    body: { email, password: "password123!", name: email },
    asResponse: true,
  });
  const cookie = res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  const { user } = (await res.json()) as { user: { id: string } };
  return { userId: user.id, headers: new Headers({ cookie }) };
}

describe("organization invitation acceptance", () => {
  it("lets the invited user accept a pending invitation by id and become a member", async () => {
    const owner = await signUp("owner@example.com");

    const org = (await auth.api.createOrganization({
      headers: owner.headers,
      body: { name: "Acme", slug: `acme-${nanoid(8)}` },
    })) as { id: string };

    const invitation = (await auth.api.createInvitation({
      headers: owner.headers,
      body: { organizationId: org.id, email: "invitee@example.com", role: "admin" },
    })) as { id: string };

    // The emailed link routes to /accept-invitation/{id}; the accept action
    // hands that id straight to Better Auth.
    const invitee = await signUp("invitee@example.com");
    await auth.api.acceptInvitation({
      headers: invitee.headers,
      body: { invitationId: invitation.id },
    });

    const member = await prisma.member.findFirst({
      where: { organizationId: org.id, userId: invitee.userId },
    });
    expect(member?.role).toBe("admin");

    const accepted = await prisma.invitation.findUnique({
      where: { id: invitation.id },
    });
    expect(accepted?.status).toBe("accepted");
  });

  it("rejects acceptance by a user whose email does not match the invitation", async () => {
    const owner = await signUp("owner@example.com");

    const org = (await auth.api.createOrganization({
      headers: owner.headers,
      body: { name: "Acme", slug: `acme-${nanoid(8)}` },
    })) as { id: string };

    const invitation = (await auth.api.createInvitation({
      headers: owner.headers,
      body: { organizationId: org.id, email: "invitee@example.com", role: "admin" },
    })) as { id: string };

    const stranger = await signUp("stranger@example.com");
    await expect(
      auth.api.acceptInvitation({
        headers: stranger.headers,
        body: { invitationId: invitation.id },
      }),
    ).rejects.toThrow();

    const member = await prisma.member.findFirst({
      where: { organizationId: org.id, userId: stranger.userId },
    });
    expect(member).toBeNull();
  });

  // A project with an owner, an admin and a pending invitation sent by one of them.
  async function invitedBy(sender: "owner" | "admin", role: "owner" | "admin" | "member") {
    const owner = await signUp("owner@example.com");
    const admin = await signUp("admin@example.com");
    const invitee = await signUp("invitee@example.com");
    const org = (await auth.api.createOrganization({
      headers: owner.headers,
      body: { name: "Acme", slug: `acme-${nanoid(8)}` },
    })) as { id: string };
    await prisma.member.create({
      data: { id: nanoid(), organizationId: org.id, userId: admin.userId, role: "admin" },
    });
    const from = sender === "owner" ? owner : admin;
    const invitation = (await auth.api.createInvitation({
      headers: from.headers,
      body: { organizationId: org.id, email: "invitee@example.com", role },
    })) as { id: string };
    const senderMember = { organizationId: org.id, userId: from.userId };
    const accept = () =>
      auth.api.acceptInvitation({ headers: invitee.headers, body: { invitationId: invitation.id } });
    const joined = () => prisma.member.count({ where: { organizationId: org.id, userId: invitee.userId } });
    return { invitation, senderMember, accept, joined };
  }

  const noLongerValid = { status: "FORBIDDEN", body: { message: "This invitation is no longer valid" } };

  it("refuses an invitation whose sender was removed from the project", async () => {
    const { invitation, senderMember, accept, joined } = await invitedBy("admin", "admin");
    await prisma.member.deleteMany({ where: senderMember });
    // Being an owner somewhere else does not count.
    await prisma.organization.create({
      data: {
        id: nanoid(),
        name: "Other",
        slug: `other-${nanoid(8)}`,
        members: { create: { id: nanoid(), userId: senderMember.userId, role: "owner" } },
      },
    });

    await expect(accept()).rejects.toMatchObject(noLongerValid);
    expect(await joined()).toBe(0);
    expect((await prisma.invitation.findUniqueOrThrow({ where: { id: invitation.id } })).status).toBe("pending");
  });

  it("refuses an invitation whose sender was demoted to member, and accepts it once they are admin again", async () => {
    const { senderMember, accept, joined } = await invitedBy("admin", "member");
    await prisma.member.updateMany({ where: senderMember, data: { role: "member" } });
    await expect(accept()).rejects.toMatchObject(noLongerValid);
    expect(await joined()).toBe(0);

    await prisma.member.updateMany({ where: senderMember, data: { role: "admin" } });
    await accept();
    expect(await joined()).toBe(1);
  });

  it("after an owner became an admin, their owner invitation is refused but an admin invitation still works", async () => {
    const asOwner = await invitedBy("owner", "owner");
    await prisma.member.updateMany({ where: asOwner.senderMember, data: { role: "admin" } });
    await expect(asOwner.accept()).rejects.toMatchObject(noLongerValid);
    expect(await asOwner.joined()).toBe(0);

    await prisma.invitation.update({ where: { id: asOwner.invitation.id }, data: { role: "admin" } });
    await asOwner.accept();
    expect(await asOwner.joined()).toBe(1);
  });

  it("refuses an invitation for someone who is already a member, and keeps their one membership", async () => {
    const { invitation, senderMember, accept, joined } = await invitedBy("owner", "admin");
    const invitee = await prisma.user.findUniqueOrThrow({ where: { email: "invitee@example.com" } });
    const membership = { organizationId: senderMember.organizationId, userId: invitee.id, role: "member" };
    await prisma.member.create({ data: { id: nanoid(), ...membership } });

    await expect(accept()).rejects.toMatchObject({ body: { message: "You are already a member of this project" } });
    expect(await joined()).toBe(1);
    expect((await prisma.invitation.findUniqueOrThrow({ where: { id: invitation.id } })).status).toBe("pending");
    await expect(prisma.member.create({ data: { id: nanoid(), ...membership } })).rejects.toMatchObject({ code: "P2002" });
  });

  it("answers an unknown invitation id with Better Auth's own error", async () => {
    const user = await signUp("invitee@example.com");
    await expect(
      auth.api.acceptInvitation({ headers: user.headers, body: { invitationId: "unknown" } }),
    ).rejects.toMatchObject({ status: "BAD_REQUEST", body: { code: "INVITATION_NOT_FOUND" } });
  });
});
