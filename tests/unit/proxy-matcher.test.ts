import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { config, proxy } from "@/proxy";
import { sanitizeRedirect } from "@/lib/utils";

const runs = (url: string) => unstable_doesMiddlewareMatch({ config, url });

describe("proxy matcher", () => {
  it("leaves the webhook receivers out (no body buffering, no injected headers)", () => {
    expect(runs("/n/abc123")).toBe(false);
    expect(runs("/api/paddle/webhook")).toBe(false);
    expect(runs("/api/github/webhook")).toBe(false);
  });

  it("excludes exactly those routes, not everything under their prefix", () => {
    for (const url of ["/n/abc/x", "/api/github/webhooks", "/api/github/webhook-settings", "/api/paddle/webhookX", "/api/paddle/webhook/extra"]) {
      expect(runs(url)).toBe(true);
    }
  });

  it("still runs on pages, auth and the GitHub connect callback", () => {
    for (const url of ["/", "/webhooks", "/notifications", "/sign-in", "/api/auth/sign-in/email", "/api/github/callback", "/n"]) {
      expect(runs(url)).toBe(true);
    }
  });
});

describe("sign-in redirect", () => {
  it("keeps the query string, and it survives sanitizeRedirect", async () => {
    const res = await proxy(new NextRequest("https://app.test/messages?status=failed&webhook=wh_1"));
    const redirect = new URL(res.headers.get("location")!).searchParams.get("redirect");
    expect(redirect).toBe("/messages?status=failed&webhook=wh_1");
    expect(sanitizeRedirect(redirect)).toBe(redirect);
  });

  it("cannot be turned into an open redirect", async () => {
    for (const url of ["https://app.test//evil.com?x=1", "https://app.test/a?next=//evil.com", "https://app.test/%2F%2Fevil.com"]) {
      const res = await proxy(new NextRequest(url));
      const redirect = new URL(res.headers.get("location")!).searchParams.get("redirect")!;
      const target = new URL(sanitizeRedirect(redirect), "https://app.test");
      expect(target.origin).toBe("https://app.test");
    }
  });
});
