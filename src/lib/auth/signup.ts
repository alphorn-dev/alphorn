import { prisma } from "../db";

/**
 * Public sign-up is open unless DISABLE_SIGNUP=true. Even then it stays open
 * while no user exists, so a fresh install can create its first account.
 */
export async function isSignupOpen(): Promise<boolean> {
  if (process.env.DISABLE_SIGNUP !== "true") return true;
  return (await prisma.user.count()) === 0;
}

/**
 * An invitation only carries the authority of whoever sent it, like an invite link: it stops
 * working once they are no longer an admin or owner of the project (for an owner invitation:
 * an owner), or while their account is locked.
 */
export async function isInvitationSenderActive(invitation: {
  organizationId: string;
  inviterId: string;
  role: string | null;
}): Promise<boolean> {
  const sender = await prisma.member.findFirst({
    where: {
      organizationId: invitation.organizationId,
      userId: invitation.inviterId,
      role: { in: invitation.role === "owner" ? ["owner"] : ["owner", "admin"] },
      user: { disabledAt: null },
    },
    select: { id: true },
  });
  return sender !== null;
}

/**
 * Whether a new account may be created for this email. With sign-up closed,
 * only emails holding a pending, unexpired invitation get through. Invite
 * links carry no email, so they only work for existing accounts then.
 */
export async function canCreateUser(email: string): Promise<boolean> {
  if (await isSignupOpen()) return true;
  const invitations = await prisma.invitation.findMany({
    where: {
      email: { equals: email, mode: "insensitive" },
      status: "pending",
      expiresAt: { gt: new Date() },
    },
    select: { organizationId: true, inviterId: true, role: true },
  });
  for (const invitation of invitations) {
    if (await isInvitationSenderActive(invitation)) return true;
  }
  return false;
}
