import { prisma } from "../db";

/**
 * Account columns that stay empty: GitHub, Google, Microsoft and OIDC are only used to sign in.
 * Better Auth would only read the idToken, as a hint for the OIDC provider's logout page.
 */
export const NO_PROVIDER_TOKENS = { accessToken: null, refreshToken: null, idToken: null };

/** Startup hook: removes the tokens versions before this one stored in plaintext. */
export async function clearStoredProviderTokens(): Promise<void> {
  await prisma.account.updateMany({
    where: { OR: [{ accessToken: { not: null } }, { refreshToken: { not: null } }, { idToken: { not: null } }] },
    data: NO_PROVIDER_TOKENS,
  });
}
