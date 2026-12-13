import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { proxy } from "@/proxy";

describe("Auth protection", () => {
  it("redirects unauthenticated dashboard requests to sign-in", async () => {
    const req = new NextRequest("https://notifex.test/webhooks");

    const res = await proxy(req);

    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(
      "https://notifex.test/sign-in?redirect=%2Fwebhooks"
    );
  });

  it("allows public paths without auth and forwards the pathname header", async () => {
    const req = new NextRequest("https://notifex.test/api/health");

    const res = await proxy(req);

    expect(res.status).toBe(200);
    expect(res.headers.get("x-pathname")).toBe("/api/health");
  });

  it("treats the invitation acceptance page as public", async () => {
    const req = new NextRequest("https://notifex.test/accept-invitation/inv123");

    const res = await proxy(req);

    expect(res.status).toBe(200);
    expect(res.headers.get("x-pathname")).toBe("/accept-invitation/inv123");
  });

  it("treats Better Auth API routes as public", async () => {
    const req = new NextRequest("https://notifex.test/api/auth/get-session");

    const res = await proxy(req);

    expect(res.status).toBe(200);
    expect(res.headers.get("x-pathname")).toBe("/api/auth/get-session");
  });

  it("allows authenticated requests with the regular session cookie", async () => {
    const req = new NextRequest("https://notifex.test/webhooks", {
      headers: {
        cookie: "better-auth.session_token=session123",
      },
    });

    const res = await proxy(req);

    expect(res.status).toBe(200);
    expect(res.headers.get("x-pathname")).toBe("/webhooks");
  });

  it("allows authenticated requests with the secure session cookie", async () => {
    const req = new NextRequest("https://notifex.test/webhooks", {
      headers: {
        cookie: "__Secure-better-auth.session_token=session123",
      },
    });

    const res = await proxy(req);

    expect(res.status).toBe(200);
    expect(res.headers.get("x-pathname")).toBe("/webhooks");
  });
});
