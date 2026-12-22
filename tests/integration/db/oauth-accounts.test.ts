import { nanoid } from "nanoid";
import { handleOAuthUserInfo } from "better-auth/oauth2";
import { describe, expect, it } from "vitest";
import { auth } from "@/lib/auth";
import { clearStoredProviderTokens } from "@/lib/auth/provider-tokens";
import { prisma } from "@/lib/db";

type Args = Parameters<typeof handleOAuthUserInfo>;

/** What Better Auth's callback route does after the provider answered. */
async function signIn(accountId: string, email: string, emailVerified: boolean) {
  const context = await auth.$context;
  return handleOAuthUserInfo({ context, headers: new Headers() } as unknown as Args[0], {
    userInfo: { id: accountId, email, emailVerified, name: "G" },
    account: { providerId: "github", accountId, accessToken: "gho_secret", refreshToken: "ghr_secret", idToken: "id.secret" },
  } as Args[1]);
}

const verifiedUser = (email: string) =>
  prisma.user.create({ data: { id: nanoid(), email, name: "V", emailVerified: true } });

const TOKENS = { accessToken: true, refreshToken: true, idToken: true };
const NONE = { accessToken: null, refreshToken: null, idToken: null };

describe("sign-in with a provider", () => {
  it("links to an existing account only with an email the provider verified", async () => {
    const user = await verifiedUser("v@example.com");
    expect((await signIn("1", "v@example.com", false)).error).toBe("account not linked");
    expect(await prisma.account.count()).toBe(0);

    expect((await signIn("1", "v@example.com", true)).error).toBeNull();
    expect(await prisma.account.findFirstOrThrow()).toMatchObject({ userId: user.id, providerId: "github", accountId: "1" });
  });

  it("keeps working for a linked account whatever the provider says about the email", async () => {
    const user = await verifiedUser("v@example.com");
    await prisma.account.create({ data: { id: nanoid(), userId: user.id, providerId: "github", accountId: "1", accessToken: "gho_old" } });
    expect((await signIn("1", "v@example.com", false)).data?.user.id).toBe(user.id);
    // And clears the token an older version stored.
    expect(await prisma.account.findFirstOrThrow({ select: TOKENS })).toEqual(NONE);
  });

  it("stores no provider tokens for a new user", async () => {
    expect((await signIn("2", "new@example.com", true)).error).toBeNull();
    expect(await prisma.account.findFirstOrThrow({ select: TOKENS })).toEqual(NONE);
  });
});

describe("clearStoredProviderTokens", () => {
  it("clears old tokens and leaves passwords alone", async () => {
    const user = await verifiedUser("v@example.com");
    await prisma.account.createMany({
      data: [
        { id: "a", userId: user.id, providerId: "google", accountId: "1", accessToken: "x", refreshToken: "y", idToken: "z", scope: "email" },
        { id: "b", userId: user.id, providerId: "credential", accountId: user.id, password: "hash" },
      ],
    });
    await clearStoredProviderTokens();
    expect(await prisma.account.findUniqueOrThrow({ where: { id: "a" } })).toMatchObject({ ...NONE, scope: "email" });
    expect((await prisma.account.findUniqueOrThrow({ where: { id: "b" } })).password).toBe("hash");
  });
});
