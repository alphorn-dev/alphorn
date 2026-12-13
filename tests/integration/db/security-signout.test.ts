import { nanoid } from "nanoid";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

// The app's security client with a fake Pulseward: the policy below is what it pulls.
// src/lib/security.ts keeps an existing client on globalThis.
const policy = vi.hoisted(() => ({ blocklist: [] as object[], stepUp: [] as object[] }));
vi.mock("@/lib/security", async (importOriginal) => {
  const { createSecurity } = await import("@pulseward/security");
  (globalThis as { __pulsewardSecurity?: unknown }).__pulsewardSecurity = createSecurity({
    endpoint: "https://pulseward.test/ingest/security",
    key: "test",
    clientIp: { trustedProxies: 1 },
    logger: { warn: () => {} },
    fetch: (async (url: string) =>
      new Response(JSON.stringify(String(url).endsWith("/v1/policy") ? { version: Date.now(), mode: "monitor", refreshSeconds: 60, rules: {}, allowlist: [], clear: [], blockCountries: [], ...policy } : {}))) as typeof fetch,
  });
  return importOriginal();
});

import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { security } from "@/lib/security";
import { proxy } from "@/proxy";

const PASSWORD = "correct-horse-battery-1";
const headers = () => new Headers({ "x-forwarded-for": "203.0.113.5", "user-agent": "vitest" });

/** Signs in and returns the signed session cookie Better Auth set ("<token>.<signature>"). */
async function signIn(email: string): Promise<{ userId: string; cookie: string }> {
  const { headers: h, response } = await auth.api.signInEmail({ body: { email, password: PASSWORD }, headers: headers(), returnHeaders: true });
  const cookie = h.getSetCookie().find((c) => c.startsWith("better-auth.session_token="))!.split(";")[0];
  return { userId: response.user.id, cookie };
}

async function signedIn() {
  const email = `u_${nanoid(8).toLowerCase()}@example.com`;
  await auth.api.signUpEmail({ body: { email, password: PASSWORD, name: "U" }, headers: headers() });
  return { email, ...(await signIn(email)) };
}

async function setPolicy(p: Partial<typeof policy>) {
  Object.assign(policy, { blocklist: [], stepUp: [], ...p });
  await security.refreshPolicy();
}

const page = (cookie: string) => new NextRequest("https://app.test/dashboard", { headers: { cookie, "x-forwarded-for": "203.0.113.5" } });

const sessions = (userId: string) => prisma.session.count({ where: { userId } });

describe("Pulseward account actions", () => {
  it("a blocked account is signed out on its next page and cannot sign in again", async () => {
    const u = await signedIn();
    await setPolicy({ blocklist: [{ kind: "account", value: u.userId }] });

    const res = await proxy(page(u.cookie));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("https://app.test/sign-in");
    expect(res.headers.get("set-cookie")).toContain("better-auth.session_token=;");
    expect(await sessions(u.userId)).toBe(0);

    // Every sign-in method ends in a session, which is refused for a blocked account.
    // The code is what makes the OAuth callback redirect to /sign-in instead of failing raw.
    await expect(auth.api.signInEmail({ body: { email: u.email, password: PASSWORD }, headers: headers() })).rejects.toMatchObject({ statusCode: 403, body: { code: "SIGN_IN_BLOCKED" } });
  });

  it("Require new sign-in ends sessions older than it once; a new sign-in passes", async () => {
    const u = await signedIn();
    await setPolicy({ stepUp: [{ kind: "account", value: u.userId, since: new Date(Date.now() + 1000).toISOString() }] });

    expect((await proxy(page(u.cookie))).status).toBe(303);
    expect(await sessions(u.userId)).toBe(0);

    await setPolicy({ stepUp: [{ kind: "account", value: u.userId, since: new Date(Date.now() - 1000).toISOString() }] });
    expect((await proxy(page((await signIn(u.email)).cookie))).status).toBe(200);
  });

  it("Require new sign-in keeps the sessions signed in after it", async () => {
    const u = await signedIn();
    const since = new Date(Date.now() + 1000);
    await setPolicy({ stepUp: [{ kind: "account", value: u.userId, since: since.toISOString() }] });
    // Another device already signed in again after the step-up.
    const fresh = await signIn(u.email);
    await prisma.session.updateMany({ where: { token: fresh.cookie.split("=")[1].split(".")[0] }, data: { createdAt: new Date(since.getTime() + 1000) } });

    expect((await proxy(page(u.cookie))).status).toBe(303);
    expect(await sessions(u.userId)).toBe(1);
    expect((await proxy(page(fresh.cookie))).status).toBe(200);
  });

  it("never guards public pages, whose paths can carry tokens", async () => {
    const u = await signedIn();
    await setPolicy({ blocklist: [{ kind: "account", value: u.userId }] });
    const invite = new NextRequest("https://app.test/invite/secret-token", { headers: { cookie: u.cookie } });
    expect((await proxy(invite)).status).toBe(200);
  });

  it("other users and policies without account entries are untouched", async () => {
    const u = await signedIn();
    await setPolicy({ blocklist: [{ kind: "account", value: "someone-else" }] });
    expect((await proxy(page(u.cookie))).status).toBe(200);
    await setPolicy({});
    expect((await proxy(page(u.cookie))).status).toBe(200);
    expect(await sessions(u.userId)).toBeGreaterThan(0);
  });
});
