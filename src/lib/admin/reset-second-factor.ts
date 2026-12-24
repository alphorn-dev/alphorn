import { prisma } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";

/**
 * Account recovery for a user who lost every second factor: removes their passkeys and
 * authenticator app and signs them out everywhere. They then sign in with their password or
 * SSO and can set up a new factor. Shared by the admin panel and `pnpm reset-2fa`.
 * `tx`: the caller's transaction (the admin panel writes its operator-log row in it).
 */
export async function resetSecondFactor(
  userId: string,
  tx?: Prisma.TransactionClient,
): Promise<{ passkeys: number; twoFactors: number; sessions: number }> {
  if (!tx) return prisma.$transaction((own) => resetSecondFactor(userId, own));
  const passkeys = await tx.passkey.deleteMany({ where: { userId } });
  const twoFactors = await tx.twoFactor.deleteMany({ where: { userId } });
  await tx.user.update({ where: { id: userId }, data: { twoFactorEnabled: false } });
  const sessions = await tx.session.deleteMany({ where: { userId } });
  return { passkeys: passkeys.count, twoFactors: twoFactors.count, sessions: sessions.count };
}
