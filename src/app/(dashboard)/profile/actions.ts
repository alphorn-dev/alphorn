"use server";

import { headers } from "next/headers";
import { prisma } from "@/lib/db";
import { auth, emailChangeKey } from "@/lib/auth";
import { currentUserHasPassword, requireSession } from "@/lib/auth/server";
import { factorState, grantPasskeyReauth } from "@/lib/auth/second-factor-hooks";
import { hasSecondFactor, REAUTH_MS } from "@/lib/auth/second-factor";
import { APIError } from "better-auth/api";
import { hasLiveSubscription } from "@/lib/billing/subscription";
import { enforceRateLimit, RateLimitError } from "@/lib/rate-limit";
import { recordAudit } from "@/lib/audit";
import { isMailerConfigured } from "@/lib/email/mailer";
import { errorLogFields } from "@/channels/errors";
import { logger } from "@/lib/logger";
import { requestContext, security } from "@/lib/security";
import {
  validateEmailChangeRequest,
  type EmailChangeValidationResult,
} from "./email-change-validation";
import { z } from "zod";
import { runAction, UserError, type ActionResult } from "@/lib/action-result";
import { deleteMessagesBefore } from "@/worker/retention";
import { idSchema } from "@/lib/schemas";
import { revalidatePath } from "next/cache";

const passwordSchema = z.string().max(1024);
const newEmailSchema = z.string().trim().max(254).pipe(z.email("Enter a valid email address"));

async function reportRateLimited(userId: string, limiter: string): Promise<void> {
  void security.rateLimited({ userId, limiter, ...(await requestContext()) });
}

/** A wrong password on a re-confirmation is a failed credential check (brute force detection). */
async function reportWrongPassword(user: { id: string; email: string }, reason: string): Promise<void> {
  void security.loginFailed({ userId: user.id, email: user.email, reason, ...(await requestContext()) });
}

export type RequestEmailChangeResult =
  | { ok: true }
  | { ok: false; reason: "rate_limited"; retryAfterSec: number }
  | Exclude<EmailChangeValidationResult, { ok: true }>;

export async function requestEmailChange(
  currentPasswordArg: string,
  newEmailArg: string,
): Promise<ActionResult<RequestEmailChangeResult>> {
  return runAction(async () => {
    const session = await requireSession();
    const currentPassword = passwordSchema.parse(currentPasswordArg);
    const newEmail = newEmailSchema.parse(newEmailArg);

    try {
      await enforceRateLimit(`app:requestEmailChange:${session.user.id}`, 5, 60_000);
    } catch (err) {
      if (err instanceof RateLimitError) {
        void reportRateLimited(session.user.id, "app:requestEmailChange");
        return { ok: false, reason: "rate_limited", retryAfterSec: Math.ceil(err.retryAfterMs / 1000) };
      }
      throw err;
    }

    if (!isMailerConfigured()) throw new UserError("Email change is unavailable on this instance.");

    const validation = await validateEmailChangeRequest(
      session.user.id,
      session.user.email,
      currentPassword,
      newEmail,
    );
    if (!validation.ok) {
      if (validation.reason === "invalid_password") void reportWrongPassword(session.user, "email_change");
      return validation;
    }

    // The link works only while this session exists (assertEmailChangeSession). Valid as long as the
    // link, one hour; the retention sweep removes it.
    const updateTo = newEmail.trim().toLowerCase();
    const id = emailChangeKey(session.user.id, updateTo);
    const request = { value: session.session.id, expiresAt: new Date(Date.now() + 3_600_000) };
    await prisma.verification.upsert({ where: { id }, create: { id, identifier: id, ...request }, update: request });

    // Better Auth sends no mail to an address that already has an account, and says nothing. Not
    // awaited, or the time the mail takes would tell; a failed mail is logged where it is sent.
    void auth.api
      .changeEmail({ headers: await headers(), body: { newEmail: updateTo } })
      .catch((err) =>
        // Not the message: SMTP rejections usually quote the recipient address.
        logger.info({ component: "auth", userId: session.user.id, ...errorLogFields(err) }, "Email change request failed"),
      );

    return { ok: true };
  });
}

export type ConfirmPasswordResult =
  | { ok: true }
  | { ok: false; reason: "invalid_password" }
  | { ok: false; reason: "rate_limited"; retryAfterSec: number };

/** Re-authentication before adding or removing a passkey (PASSKEY_REAUTH_PATHS in @/lib/auth/second-factor). */
export async function confirmPasswordForPasskey(passwordArg: string): Promise<ActionResult<ConfirmPasswordResult>> {
  return runAction(async () => {
    const session = await requireSession();
    const password = passwordSchema.parse(passwordArg);

    try {
      await enforceRateLimit(`app:confirmPassword:${session.user.id}`, 5, 60_000);
    } catch (err) {
      if (err instanceof RateLimitError) {
        void reportRateLimited(session.user.id, "app:confirmPassword");
        return { ok: false, reason: "rate_limited", retryAfterSec: Math.ceil(err.retryAfterMs / 1000) };
      }
      throw err;
    }

    try {
      await auth.api.verifyPassword({ headers: await headers(), body: { password } });
    } catch (err) {
      if (err instanceof APIError) {
        void reportWrongPassword(session.user, "passkey_reauth");
        return { ok: false, reason: "invalid_password" };
      }
      throw err;
    }

    await grantPasskeyReauth(session.session.id, session.user.id);
    return { ok: true };
  });
}

export type DeleteAccountResult =
  | { ok: true }
  | { ok: false; reason: "invalid_password" | "second_factor_required" }
  | { ok: false; reason: "rate_limited"; retryAfterSec: number };

/**
 * Deleting the account needs a fresh proof, so a hijacked session can't do it: the password
 * (users who have one) and a second factor proven in the last REAUTH_MS (users who have one).
 * The client proves the factor first via verify-totp or a passkey sign-in, which stamp
 * secondFactorAt on the session. SSO-only users without a factor need nothing extra.
 */
export async function deleteAccount(passwordArg?: string): Promise<ActionResult<DeleteAccountResult>> {
  return runAction(async () => {
    const session = await requireSession();
    const password = passwordSchema.optional().parse(passwordArg);
    const userId = session.user.id;

    try {
      await enforceRateLimit(`app:deleteAccount:${userId}`, 5, 60_000);
    } catch (err) {
      if (err instanceof RateLimitError) {
        void reportRateLimited(userId, "app:deleteAccount");
        return { ok: false, reason: "rate_limited", retryAfterSec: Math.ceil(err.retryAfterMs / 1000) };
      }
      throw err;
    }

    if (await currentUserHasPassword()) {
      try {
        await auth.api.verifyPassword({ headers: await headers(), body: { password: String(password ?? "") } });
      } catch (err) {
        if (err instanceof APIError) {
          void reportWrongPassword(session.user, "delete_account");
          return { ok: false, reason: "invalid_password" };
        }
        throw err;
      }
    }

    const proven = session.session.secondFactorAt;
    if (
      hasSecondFactor(await factorState(userId)) &&
      !(proven && Date.now() - new Date(proven).getTime() <= REAUTH_MS)
    ) {
      return { ok: false, reason: "second_factor_required" };
    }

    /** Throws when the account can't be deleted, else returns the projects that go with it. */
    const checkDeletable = async () => {
      // Deleting the user cascades its Member rows, so a shared project where it
      // is the only owner would be left ownerless.
      const soleOwnerOfShared = await prisma.member.findMany({
        where: {
          userId,
          role: "owner",
          organization: {
            members: {
              some: { userId: { not: userId } },
              none: { userId: { not: userId }, role: "owner" },
            },
          },
        },
        select: { organization: { select: { name: true } } },
      });
      if (soleOwnerOfShared.length > 0) {
        const names = soleOwnerOfShared.map((m) => m.organization.name).join(", ");
        throw new UserError(`Transfer ownership of ${names} before deleting your account.`);
      }

      // Sole-member projects are deleted with the account (below), so the same
      // guard as deleteProject() applies to them.
      const soleOwned = await prisma.member.findMany({
        where: { userId, organization: { members: { every: { userId } } } },
        select: { organizationId: true },
      });
      const soleOrgIds = soleOwned.map((m) => m.organizationId);
      if (await hasLiveSubscription(soleOrgIds)) {
        throw new UserError(
          "Cancel the subscription of your project in Billing before deleting your account.",
        );
      }
      return soleOrgIds;
    };

    // The messages of these projects are deleted in batches first, as one cascade over all of
    // them does not fit into the transaction below. That can take minutes, and someone who joins
    // meanwhile would keep a project without its messages. So close the ways in, then look again
    // who is a member: an accept that was faster shows up here, a later one fails.
    const closing = await checkDeletable();
    await prisma.$transaction([
      prisma.inviteLink.deleteMany({ where: { organizationId: { in: closing }, usedAt: null } }),
      prisma.invitation.deleteMany({ where: { organizationId: { in: closing }, status: "pending" } }),
    ]);
    const purging = await checkDeletable();
    // Webhooks stay on, the cascade takes what arrives meanwhile. When this request is cut off,
    // the account and its projects are still there, and deleting it again continues.
    if (purging.length > 0) await deleteMessagesBefore(purging, new Date());
    // Again: a checkout can complete during the purge, and the user can invite someone.
    await checkDeletable();

    const left = await prisma.$transaction(async (tx) => {
      const memberships = await tx.member.findMany({
        where: { userId },
        select: { organizationId: true, role: true },
      });

      const orgIds = memberships.map((m) => m.organizationId);

      const orgMemberCounts = await tx.member.groupBy({
        by: ["organizationId"],
        where: { organizationId: { in: orgIds } },
        _count: { id: true },
      });

      const soleOrgIds = orgMemberCounts
        .filter((g) => g._count.id === 1)
        .map((g) => g.organizationId);

      // Double-check: for sole-member orgs, verify this user is actually that member
      if (soleOrgIds.length > 0) {
        const verified = await tx.member.findMany({
          where: {
            organizationId: { in: soleOrgIds },
            userId,
          },
          select: { organizationId: true },
        });
        const verifiedIds = new Set(verified.map((m) => m.organizationId));

        const safeToDelete = soleOrgIds.filter((id) => verifiedIds.has(id));

        if (safeToDelete.length > 0) {
          // Deleting Organization cascades: Members, Invitations, InviteLinks,
          // Webhooks, Channels, WebhookChannels, Messages, Deliveries,
          // OrganizationSettings
          await tx.organization.deleteMany({
            where: { id: { in: safeToDelete } },
          });
        }
      }

      // Delete the user - cascades: Sessions, Accounts, TwoFactors,
      // remaining Members, Invitations, InviteLinks
      // (deleteMany: a second attempt running in parallel may have been faster).
      await tx.user.deleteMany({ where: { id: userId } });
      // The messages are purged above, but the cascade over what is left (new
      // messages, audit log) can still take longer than Prisma's 5s default.
      return memberships.filter((m) => !soleOrgIds.includes(m.organizationId));
    }, { timeout: 120_000 });

    // The shared projects lost a member: their admins see it in the audit log.
    for (const m of left) {
      await recordAudit({
        orgId: m.organizationId,
        actor: { type: "user", userId, deleted: true },
        action: "member.leave",
        target: { type: "user", id: userId, name: session.user.name },
        metadata: { role: m.role },
      });
    }
    return { ok: true };
  });
}

/** Signs out one other session of the user, or all others without an id. Never the current one. */
export async function signOutOtherSessions(sessionIdArg?: string): Promise<ActionResult> {
  return runAction(async () => {
    const { session, user } = await requireSession();
    const sessionId = idSchema.optional().parse(sessionIdArg);
    const { count } = await prisma.session.deleteMany({
      where: { userId: user.id, AND: [{ id: { not: session.id } }, ...(sessionId ? [{ id: sessionId }] : [])] },
    });
    if (count > 0) void security.sessionRevoked({ userId: user.id, reason: "user", ...(await requestContext()) });
    revalidatePath("/profile");
  });
}

/** Leaves a project the user doesn't own. Works for projects they are locked out of by the 2FA rule. */
export async function leaveProject(organizationIdArg: string): Promise<ActionResult> {
  return runAction(async () => {
    const { user } = await requireSession();
    const organizationId = idSchema.parse(organizationIdArg);
    const member = await prisma.member.findFirst({ where: { organizationId, userId: user.id }, select: { id: true, role: true } });
    if (!member) throw new UserError("You are not a member of this project");
    if (member.role === "owner") throw new UserError("Transfer the ownership in the project's settings first");
    // Only with the role just read: an ownership transfer running in parallel must not end with
    // the new owner gone.
    const { count } = await prisma.member.deleteMany({ where: { id: member.id, role: member.role } });
    if (count === 0) throw new UserError("Your role in this project has just changed. Please try again.");
    await recordAudit({
      orgId: organizationId,
      actor: { type: "user", userId: user.id },
      action: "member.leave",
      target: { type: "user", id: user.id, name: user.name },
      metadata: { role: member.role },
    });
    revalidatePath("/profile");
  });
}
