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

async function signedIn() {
  const email = `u_${nanoid(8).toLowerCase()}@example.com`;
  await auth.api.signUpEmail({ body: { email, password: PASSWORD, name: "U" }, headers: headers() });
  const { token, user } = await auth.api.signInEmail({ body: { email, password: PASSWORD }, headers: headers() });
  return { email, userId: user.id, token: token! };
}

async function setPolicy(p: Partial<typeof policy>) {
  Object.assign(policy, { blocklist: [], stepUp: [], ...p });
  await security.refreshPolicy();
}

const page = (token: string) =>
  new NextRequest("https://app.test/dashboard", { headers: { cookie: `better-auth.session_token=${token}.sig`, "x-forwarded-for": "203.0.113.5" } });

const sessions = (userId: string) => prisma.session.count({ where: { userId } });

describe("Pulseward account actions", () => {
  it("a blocked account is signed out on its next page and cannot sign in again", async () => {
    const u = await signedIn();
    await setPolicy({ blocklist: [{ kind: "account", value: u.userId }] });

    const res = await proxy(page(u.token));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe("https://app.test/sign-in");
    expect(res.headers.get("set-cookie")).toContain("better-auth.session_token=;");
    expect(await sessions(u.userId)).toBe(0);

    // Every sign-in method ends in a session, which is refused for a blocked account.
    await expect(auth.api.signInEmail({ body: { email: u.email, password: PASSWORD }, headers: headers() })).rejects.toMatchObject({ statusCode: 403 });
  });

  it("Require new sign-in ends sessions older than it once; a new sign-in passes", async () => {
    const u = await signedIn();
    await setPolicy({ stepUp: [{ kind: "account", value: u.userId, since: new Date(Date.now() + 1000).toISOString() }] });

    expect((await proxy(page(u.token))).status).toBe(307);
    expect(await sessions(u.userId)).toBe(0);

    await setPolicy({ stepUp: [{ kind: "account", value: u.userId, since: new Date(Date.now() - 1000).toISOString() }] });
    const { token } = await auth.api.signInEmail({ body: { email: u.email, password: PASSWORD }, headers: headers() });
    expect((await proxy(page(token!))).status).toBe(200);
  });

  it("other users and policies without account entries are untouched", async () => {
    const u = await signedIn();
    await setPolicy({ blocklist: [{ kind: "account", value: "someone-else" }] });
    expect((await proxy(page(u.token))).status).toBe(200);
    await setPolicy({});
    expect((await proxy(page(u.token))).status).toBe(200);
    expect(await sessions(u.userId)).toBeGreaterThan(0);
  });
});
