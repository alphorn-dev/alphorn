"use server";

import { prisma } from "@/lib/db";
import { requireAdminOrOwner } from "@/lib/auth/server";
import { exceedsFreeProjectLimit, lockOwnedProjects, NEW_OWNER_AT_LIMIT } from "@/lib/auth/free-project-limit";
import { recordAudit } from "@/lib/audit";
import { auth } from "@/lib/auth";
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { randomBytes } from "crypto";
import { z } from "zod";
import { APIError } from "better-auth/api";
import { idSchema } from "@/lib/schemas";
import { runAction, UserError, type ActionResult } from "@/lib/action-result";

const roleSchema = z.enum(["member", "admin"], { error: "Invalid role" });

/** Better Auth rejects with a readable APIError (e.g. "already a member"): return it, don't mask it. */
async function authApi<T>(call: Promise<T>): Promise<T> {
  try {
    return await call;
  } catch (err) {
    if (err instanceof APIError && err.statusCode < 500 && err.message) throw new UserError(err.message);
    throw err;
  }
}

export async function getMembers() {
  const { orgId } = await requireAdminOrOwner();

  return prisma.member.findMany({
    where: { organizationId: orgId },
    include: { user: { select: { id: true, name: true, email: true } } },
    orderBy: { createdAt: "asc" },
  });
}

export async function getInvitations() {
  const { orgId } = await requireAdminOrOwner();

  return prisma.invitation.findMany({
    where: {
      organizationId: orgId,
      status: "pending",
      NOT: { email: { startsWith: "invite-link-" } },
    },
    orderBy: { createdAt: "desc" },
  });
}

export async function inviteMember(emailArg: string, roleArg: string): Promise<ActionResult> {
  return runAction(async () => {
    const { orgId } = await requireAdminOrOwner();
    const email = z.email("Enter a valid email address").max(254).parse(emailArg);
    const role = roleSchema.parse(roleArg);

    await authApi(auth.api.createInvitation({
      headers: await headers(),
      body: {
        organizationId: orgId,
        email,
        role,
      },
    }));

    revalidatePath("/settings");
  });
}

export async function removeMember(memberId: string): Promise<ActionResult> {
  return runAction(async () => {
    const { orgId } = await requireAdminOrOwner();
    idSchema.parse(memberId);

    const member = await prisma.member.findFirst({
      where: { id: memberId, organizationId: orgId },
    });
    if (!member) throw new UserError("Member not found");

    if (member.role === "owner") {
      const ownerCount = await prisma.member.count({
        where: { organizationId: orgId, role: "owner" },
      });
      if (ownerCount <= 1) {
        throw new UserError("Cannot remove the last owner");
      }
    }

    await authApi(auth.api.removeMember({
      headers: await headers(),
      body: {
        organizationId: orgId,
        memberIdOrEmail: member.id,
      },
    }));

    revalidatePath("/settings");
  });
}

export async function cancelInvitation(invitationId: string): Promise<ActionResult> {
  return runAction(async () => {
    const { orgId } = await requireAdminOrOwner();
    idSchema.parse(invitationId);

    const invitation = await prisma.invitation.findFirst({
      where: { id: invitationId, organizationId: orgId },
      select: { id: true },
    });
    if (!invitation) throw new UserError("Invitation not found");

    await authApi(auth.api.cancelInvitation({
      headers: await headers(),
      body: { invitationId: invitation.id },
    }));

    revalidatePath("/settings");
  });
}

export async function getInviteLinks() {
  const { orgId } = await requireAdminOrOwner();

  const links = await prisma.inviteLink.findMany({
    where: { organizationId: orgId },
    include: {
      usedByUser: { select: { name: true, email: true } },
      createdByUser: { select: { name: true } },
    },
    orderBy: { createdAt: "desc" },
  });
  // Only an unused link is shown with its URL.
  return links.map((link) => ({ ...link, token: link.usedAt ? "" : link.token }));
}

export async function createInviteLink(roleArg: string): Promise<ActionResult<string>> {
  return runAction(async () => {
    const { session, orgId } = await requireAdminOrOwner();
    const role = roleSchema.parse(roleArg);

    const token = randomBytes(32).toString("hex");
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000); // 7 days

    const link = await prisma.inviteLink.create({
      data: {
        token,
        organizationId: orgId,
        role,
        expiresAt,
        createdByUserId: session.user.id,
      },
    });

    await recordAudit({
      orgId,
      actor: { type: "user", userId: session.user.id },
      action: "invite_link.create",
      target: { type: "invite_link", id: link.id },
      metadata: { role },
      pulseward: { target: `organization:${orgId}` },
    });
    revalidatePath("/settings");

    const baseUrl = process.env.BETTER_AUTH_URL || "http://localhost:3000";
    return `${baseUrl}/invite/${token}`;
  });
}

export async function updateMemberRole(memberId: string, roleArg: string): Promise<ActionResult> {
  return runAction(async () => {
    const { orgId } = await requireAdminOrOwner();
    idSchema.parse(memberId);
    const role = roleSchema.parse(roleArg);

    const member = await prisma.member.findFirst({
      where: { id: memberId, organizationId: orgId },
    });
    if (!member) throw new UserError("Member not found");

    if (member.role === "owner") {
      throw new UserError("Cannot change the role of an owner - use transfer ownership instead");
    }

    await authApi(auth.api.updateMemberRole({
      headers: await headers(),
      body: {
        organizationId: orgId,
        memberId: member.id,
        role,
      },
    }));

    revalidatePath("/settings");
  });
}

export async function transferOwnership(memberId: string): Promise<ActionResult> {
  return runAction(async () => {
    const { session, orgId, role } = await requireAdminOrOwner();
    if (role !== "owner") {
      throw new UserError("Only owners can transfer ownership");
    }
    idSchema.parse(memberId);

    const callerMember = await prisma.member.findFirst({
      where: { organizationId: orgId, userId: session.user.id },
      select: { id: true },
    });
    if (!callerMember) throw new Error("Permission denied");

    const targetMember = await prisma.member.findFirst({
      where: { id: memberId, organizationId: orgId },
      include: { user: { select: { name: true } } },
    });
    if (!targetMember) throw new UserError("Member not found");

    if (targetMember.userId === session.user.id) {
      throw new UserError("Cannot transfer ownership to yourself");
    }

    // One transaction (no window with two owners or none) and one audit row; Better Auth's
    // update-member-role would write a role row per call.
    await prisma.$transaction(async (tx) => {
      await lockOwnedProjects(tx, targetMember.userId);
      if (await exceedsFreeProjectLimit(targetMember.userId, orgId, tx)) throw new UserError(NEW_OWNER_AT_LIMIT);
      // Only while still an owner: of two transfers in parallel, the second one ends here.
      const { count } = await tx.member.updateMany({
        where: { id: callerMember.id, role: "owner" },
        data: { role: "admin" },
      });
      if (count === 0) throw new UserError("Only owners can transfer ownership");
      await tx.member.update({ where: { id: targetMember.id }, data: { role: "owner" } });
    });
    await recordAudit({
      orgId,
      actor: { type: "user", userId: session.user.id },
      action: "ownership.transfer",
      target: { type: "user", id: targetMember.userId, name: targetMember.user.name },
      severity: "high",
      // The event the first of the two former update-member-role calls sent (new owner).
      pulseward: { action: "update-member-role", target: `organization:${orgId}`, attributes: { role: "owner" } },
    });

    revalidatePath("/settings");
  });
}

export async function revokeInviteLink(id: string): Promise<ActionResult> {
  return runAction(async () => {
    const { session, orgId } = await requireAdminOrOwner();
    idSchema.parse(id);

    const link = await prisma.inviteLink.findFirst({
      where: { id, organizationId: orgId },
    });
    if (!link) throw new UserError("Invite link not found");

    await prisma.inviteLink.delete({ where: { id: link.id } });
    await recordAudit({
      orgId,
      actor: { type: "user", userId: session.user.id },
      action: "invite_link.revoke",
      target: { type: "invite_link", id: link.id },
      metadata: { role: link.role },
      pulseward: { target: `organization:${orgId}` },
    });
    revalidatePath("/settings");
  });
}
