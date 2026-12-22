import { getAuthenticatorName } from "@better-auth/passkey";
import {
  requireSession,
  currentUserHasPassword,
} from "@/lib/auth/server";
import { prisma } from "@/lib/db";
import { ProfileTabs } from "./profile-tabs";
import { getOrgs2FARequirements } from "../settings/actions";
import { isMailerConfigured } from "@/lib/email/mailer";
import { describeUserAgent } from "@/lib/user-agent";

export default async function ProfilePage() {
  const session = await requireSession();

  const [orgsRequiring2FA, userHasPassword, passkeys, sessions, memberships] = await Promise.all([
    getOrgs2FARequirements(),
    currentUserHasPassword(),
    prisma.passkey.findMany({
      where: { userId: session.user.id },
      select: { id: true, name: true, aaguid: true, createdAt: true },
      orderBy: { createdAt: "asc" },
    }),
    prisma.session.findMany({
      where: { userId: session.user.id, expiresAt: { gt: new Date() } },
      select: { id: true, userAgent: true, ipAddress: true, createdAt: true },
      orderBy: { createdAt: "desc" },
    }),
    prisma.member.findMany({
      where: { userId: session.user.id },
      select: {
        role: true,
        organization: {
          select: { id: true, name: true },
        },
      },
      orderBy: { createdAt: "asc" },
    }),
  ]);

  return (
    <div className="max-w-2xl">
      <h1 className="text-2xl font-bold tracking-tight">Profile</h1>
      <p className="mt-1 mb-6 text-sm text-muted-foreground">
        Manage your account settings.
      </p>
      <ProfileTabs
        user={{ name: session.user.name, email: session.user.email }}
        orgsRequiring2FACount={orgsRequiring2FA.length}
        mailerConfigured={isMailerConfigured()}
        userHasPassword={userHasPassword}
        userHasTotp={!!session.user.twoFactorEnabled}
        passkeys={passkeys.map((p) => ({
          id: p.id,
          label: p.name || getAuthenticatorName(p.aaguid) || "Passkey",
          added: p.createdAt,
        }))}
        sessions={sessions.map((s) => ({
          id: s.id,
          device: describeUserAgent(s.userAgent),
          // Better Auth stores zeros when it knows no address.
          ipAddress: s.ipAddress && /[1-9a-f]/i.test(s.ipAddress) ? s.ipAddress : null,
          signedInAt: s.createdAt,
          current: s.id === session.session.id,
        }))}
        projects={memberships.map(({ role, organization }) => ({
          id: organization.id,
          name: organization.name,
          role,
        }))}
      />
    </div>
  );
}
