"use server";

import { headers } from "next/headers";
import { prisma } from "@/lib/db";
import { auth } from "@/lib/auth";
import { requireSession } from "@/lib/auth/server";
import { randomBytes } from "crypto";
import { requestContext, security } from "@/lib/security";
import { recordAudit } from "@/lib/audit";
import { idSchema } from "@/lib/schemas";
import { runAction, UserError, type ActionResult } from "@/lib/action-result";

async function reportInvalid(userId: string, reason: string): Promise<void> {
  void security.tokenInvalid({ userId, reason: `invite_link:${reason}`, ...(await requestContext()) });
}

export async function acceptInviteLink(token: string): Promise<ActionResult> {
  return runAction(async () => {
    const session = await requireSession();

    const inviteLink = await prisma.inviteLink.findUnique({
      where: { token: idSchema.parse(token) },
    });

    if (!inviteLink || inviteLink.usedAt) {
      void reportInvalid(session.user.id, "unknown_or_used");
      throw new UserError("Invalid or already used invite link");
    }
    if (inviteLink.expiresAt < new Date()) {
      void reportInvalid(session.user.id, "expired");
      throw new UserError("Invite link has expired");
    }
    if (!["member", "admin"].includes(inviteLink.role)) {
      throw new UserError("Invite link has an invalid role");
    }

    // A link only carries the authority of whoever created it: once they are
    // no longer an admin or owner of the project, or while their account is
    // locked, it stops working.
    const creator = await prisma.member.findFirst({
      where: {
        organizationId: inviteLink.organizationId,
        userId: inviteLink.createdByUserId,
        role: { in: ["owner", "admin"] },
        user: { disabledAt: null },
      },
      select: { id: true },
    });
    if (!creator) {
      void reportInvalid(session.user.id, "creator_not_admin");
      throw new UserError("Invite link is no longer valid");
    }

    const existing = await prisma.member.findFirst({
      where: {
        organizationId: inviteLink.organizationId,
        userId: session.user.id,
      },
    });

    // A member who opens the link does not use it up for the person it is meant for.
    if (!existing) await prisma.$transaction(async (tx) => {
      // Claim atomically: two concurrent accepts of the same single-use link
      // both pass the usedAt check above, only one may get through here.
      const claimed = await tx.inviteLink.updateMany({
        where: { id: inviteLink.id, usedAt: null },
        data: { usedAt: new Date(), usedByUserId: session.user.id },
      });
      if (claimed.count === 0) {
        throw new UserError("Invalid or already used invite link");
      }
      await tx.member.create({
        data: {
          id: randomBytes(16).toString("hex"),
          organizationId: inviteLink.organizationId,
          userId: session.user.id,
          role: inviteLink.role,
        },
      });
    });

    if (!existing) {
      await recordAudit({
        orgId: inviteLink.organizationId,
        actor: { type: "user", userId: session.user.id },
        action: "member.join",
        target: { type: "user", id: session.user.id, name: session.user.name },
        metadata: { via: "invite_link", role: inviteLink.role },
      });
    }

    await auth.api.setActiveOrganization({
      headers: await headers(),
      body: { organizationId: inviteLink.organizationId },
    });
  });
}
