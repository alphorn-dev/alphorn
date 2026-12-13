"use server";

import { prisma } from "@/lib/db";
import {
  requireSession,
  requireOrgSession,
  requireAdminOrOwner,
  currentUserOrgs2FAGap,
  currentUserSatisfies2FA,
} from "@/lib/auth/server";
import { hasLiveSubscription } from "@/lib/billing/subscription";
import { auth } from "@/lib/auth";
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { reportAdminAction, requestContext, security } from "@/lib/security";
import { z } from "zod";
import { idSchema } from "@/lib/schemas";
import { runAction, UserError, type ActionResult } from "@/lib/action-result";

const orgSettingsSchema = z.object({ failureNotificationChannelId: idSchema.nullable() });

export async function getOrgSettings() {
  const session = await requireSession();
  const orgId = session.session.activeOrganizationId;
  if (!orgId) return null;

  return prisma.organizationSettings.findUnique({
    where: { organizationId: orgId },
  });
}

export async function updateOrgSettings(data: {
  failureNotificationChannelId: string | null;
}): Promise<ActionResult> {
  return runAction(async () => {
    const { orgId } = await requireAdminOrOwner();
    const { failureNotificationChannelId: channelId } = orgSettingsSchema.parse(data);

    let failureNotificationChannelId: string | null = null;
    if (channelId) {
      const channel = await prisma.channel.findFirst({
        where: {
          id: channelId,
          organizationId: orgId,
          deletedAt: null,
        },
        select: { id: true },
      });
      if (!channel) throw new UserError("Channel not found");
      failureNotificationChannelId = channel.id;
    }

    await prisma.organizationSettings.upsert({
      where: { organizationId: orgId },
      create: {
        organizationId: orgId,
        failureNotificationChannelId,
      },
      update: {
        failureNotificationChannelId,
      },
    });

    revalidatePath("/settings");
  });
}

export async function getOrgSecuritySettings() {
  const session = await requireSession();
  const orgId = session.session.activeOrganizationId;
  if (!orgId) return null;

  return prisma.organizationSettings.findUnique({
    where: { organizationId: orgId },
    select: { requireTwoFactor: true },
  });
}

export async function getProjectName() {
  const session = await requireSession();
  const orgId = session.session.activeOrganizationId;
  if (!orgId) return null;

  const org = await prisma.organization.findUnique({
    where: { id: orgId },
    select: { name: true },
  });
  return org?.name ?? null;
}

export async function updateProjectName(name: string): Promise<ActionResult> {
  return runAction(async () => {
    const { orgId } = await requireAdminOrOwner();

    const trimmed = z.string().max(1000).parse(name).trim();
    if (!trimmed) throw new UserError("Project name cannot be empty");
    if (trimmed.length > 100) throw new UserError("Project name is too long");

    await prisma.organization.update({
      where: { id: orgId },
      data: { name: trimmed },
    });

    revalidatePath("/settings");
  });
}

export async function getOrgs2FARequirements(): Promise<string[]> {
  await requireSession();
  return currentUserOrgs2FAGap();
}

export async function deleteProject(): Promise<ActionResult> {
  return runAction(async () => {
    const { session, orgId } = await requireOrgSession();

    const member = await prisma.member.findFirst({
      where: { organizationId: orgId, userId: session.user.id },
      select: { role: true },
    });
    if (member?.role !== "owner") {
      void security.accessDenied({ userId: session.user.id, permission: "project:delete", ...(await requestContext()) });
      throw new UserError("Only the owner can delete this project");
    }

    if (await hasLiveSubscription([orgId])) {
      throw new UserError(
        "Cancel your subscription in Billing before deleting this project.",
      );
    }

    await prisma.organization.delete({ where: { id: orgId } });
    void reportAdminAction(session.user.id, "project.delete", `organization:${orgId}`, "high");

    // Session.activeOrganizationId has no FK to Organization, so deletion leaves
    // a dangling reference. Point the session at another org the user belongs
    // to, or clear it so the dashboard layout can redirect to /new-project.
    const next = await prisma.member.findFirst({
      where: { userId: session.user.id },
      select: { organizationId: true },
      orderBy: { createdAt: "asc" },
    });
    await auth.api.setActiveOrganization({
      headers: await headers(),
      body: { organizationId: next?.organizationId ?? null },
    });
  });
}

export async function updateRequireTwoFactor(requireTwoFactorArg: boolean): Promise<ActionResult> {
  return runAction(async () => {
    const { session, orgId } = await requireOrgSession();
    const requireTwoFactor = z.boolean().parse(requireTwoFactorArg);

    const callerMember = await prisma.member.findFirst({
      where: { organizationId: orgId, userId: session.user.id },
    });
    if (!callerMember || !["owner", "admin"].includes(callerMember.role)) {
      void security.accessDenied({ userId: session.user.id, permission: "project:security_settings", ...(await requestContext()) });
      throw new UserError("Only owners and admins can change security settings");
    }

    if (requireTwoFactor) {
      const satisfies = await currentUserSatisfies2FA();
      if (!satisfies) {
        throw new UserError(
          "Add a passkey or an authenticator app to your own account before requiring it for the organization",
        );
      }
    }

    await prisma.organizationSettings.upsert({
      where: { organizationId: orgId },
      create: {
        organizationId: orgId,
        requireTwoFactor,
      },
      update: {
        requireTwoFactor,
      },
    });

    void reportAdminAction(
      session.user.id,
      requireTwoFactor ? "project.require_2fa.enable" : "project.require_2fa.disable",
      `organization:${orgId}`,
      requireTwoFactor ? "medium" : "high",
    );
    revalidatePath("/settings");
  });
}
