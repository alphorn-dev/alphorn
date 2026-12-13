import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { UserError } from "@/lib/action-result";

process.env.GITHUB_APP_SLUG = "alphorn-test";
process.env.GITHUB_APP_CLIENT_ID = "Iv1.test";
process.env.GITHUB_APP_CLIENT_SECRET = "test_client_secret";
process.env.GITHUB_APP_WEBHOOK_SECRET = "secret";
process.env.BETTER_AUTH_URL = "https://app.test";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(async (): Promise<{ orgId: string }> => ({ orgId: "org_1" })),
  setCookie: vi.fn(),
  logError: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ prisma: {} }));
vi.mock("@/lib/auth/server", () => ({ requireAdminOrOwner: mocks.auth }));
vi.mock("next/headers", () => ({ cookies: async () => ({ set: mocks.setCookie }) }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { url });
  },
  unstable_rethrow: () => {},
}));
vi.mock("@/lib/logger", () => {
  const logger = { info: vi.fn(), warn: vi.fn(), error: mocks.logError, child: () => logger };
  return { logger };
});

import { startGithubConnect } from "@/app/(dashboard)/webhooks/github/actions";
import { GET as callback } from "@/app/api/github/callback/route";

async function redirectOf(p: Promise<unknown>): Promise<string> {
  const err = (await p.catch((e: unknown) => e)) as { url?: string };
  return err.url ?? "";
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.auth.mockImplementation(async () => ({ orgId: "org_1" }));
});

describe("startGithubConnect (confirm button)", () => {
  it("sets the state cookie bound to the project and sends the user to GitHub OAuth", async () => {
    const url = new URL(await redirectOf(startGithubConnect("4711")));
    expect(url.origin + url.pathname).toBe("https://github.com/login/oauth/authorize");
    expect(url.searchParams.get("redirect_uri")).toBe("https://app.test/api/github/callback");

    const cookie = mocks.setCookie.mock.calls[0][0];
    expect(cookie).toMatchObject({ name: "alphorn_github_connect", httpOnly: true, sameSite: "lax", path: "/api/github/callback" });
    expect(JSON.parse(cookie.value)).toEqual({ nonce: url.searchParams.get("state"), installationId: "4711", orgId: "org_1" });
  });

  it("starts the picker flow with null", async () => {
    await redirectOf(startGithubConnect(null));
    expect(JSON.parse(mocks.setCookie.mock.calls[0][0].value).installationId).toBeNull();
  });

  it("rejects a malformed installation id without setting a cookie", async () => {
    for (const bad of ["1;drop", "", "12345678901234567890", 5 as unknown as string]) {
      expect(await redirectOf(startGithubConnect(bad))).toBe("/webhooks?github_error=install");
    }
    expect(mocks.setCookie).not.toHaveBeenCalled();
  });

  it("requires a project admin", async () => {
    mocks.auth.mockRejectedValue(new UserError("Permission denied"));
    await expect(startGithubConnect("4711")).rejects.toThrow("Permission denied");
    expect(mocks.setCookie).not.toHaveBeenCalled();
  });
});

describe("GitHub callback GET without code", () => {
  it("?start=1 only leads to the confirmation page, never to GitHub", async () => {
    const res = await callback(new NextRequest("https://app.test/api/github/callback?start=1"));
    expect(res.headers.get("location")).toBe("https://app.test/webhooks/github");
    expect(res.cookies.get("alphorn_github_connect")?.value ?? "").toBe("");
  });

  it("logs an unexpected admin check failure but not a refused permission", async () => {
    mocks.auth.mockRejectedValue(new UserError("Permission denied"));
    let res = await callback(new NextRequest("https://app.test/api/github/callback?start=1"));
    expect(res.headers.get("location")).toBe("https://app.test/webhooks?github_error=permission");
    expect(mocks.logError).not.toHaveBeenCalled();

    mocks.auth.mockRejectedValue(new Error("connection refused"));
    res = await callback(new NextRequest("https://app.test/api/github/callback?start=1"));
    expect(res.headers.get("location")).toBe("https://app.test/webhooks?github_error=permission");
    expect(mocks.logError).toHaveBeenCalledOnce();
  });
});
