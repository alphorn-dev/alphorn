import { createHash } from "crypto";
import { nanoid } from "nanoid";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WireEvent } from "@pulseward/security";

// The app's security client, but local-only (sink), in enforce mode with a low brute force
// threshold. src/lib/security.ts keeps an existing client on globalThis.
const captured = vi.hoisted(() => [] as WireEvent[]);
vi.mock("@/lib/security", async (importOriginal) => {
  const { createSecurity } = await import("@pulseward/security");
  (globalThis as { __pulsewardSecurity?: unknown }).__pulsewardSecurity = createSecurity({
    mode: "enforce",
    rules: { brute_force_account: { limit: 3 } },
    clientIp: { trustedProxies: 1 },
    sink: (events) => void captured.push(...events),
  });
  return importOriginal();
});

import { auth } from "@/lib/auth";
import { security } from "@/lib/security";

const PASSWORD = "correct-horse-battery-1";
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const from = (ip: string) => new Headers({ "x-forwarded-for": ip, "user-agent": "vitest" });

async function events(): Promise<WireEvent[]> {
  await security.flush();
  return captured.splice(0);
}

async function signIn(email: string, password: string, ip: string): Promise<number> {
  try {
    await auth.api.signInEmail({ body: { email, password }, headers: from(ip) });
    return 200;
  } catch (err) {
    return (err as { statusCode: number }).statusCode;
  }
}

async function signUp(): Promise<string> {
  const email = `u_${nanoid(8).toLowerCase()}@example.com`;
  await auth.api.signUpEmail({ body: { email, password: PASSWORD, name: "U" }, headers: from("198.51.100.9") });
  return email;
}

describe("security events from Better Auth", () => {
  beforeEach(async () => {
    await events();
    // Detection windows live in process memory; start each test from a clean slate.
    for (const ip of ["198.51.100.9", "203.0.113.1", "203.0.113.2", "203.0.113.3"]) await security.clear({ ip });
  });

  it("reports sign-up and a successful sign-in with the hashed email, never the address", async () => {
    const email = await signUp();
    expect(await signIn(email, PASSWORD, "203.0.113.1")).toBe(200);

    const sent = await events();
    const signup = sent.find((e) => e.type === "auth.signup");
    const login = sent.find((e) => e.type === "auth.login.succeeded" && e.ip === "203.0.113.1");
    expect(signup?.actor?.emailHash).toBe(sha256(email));
    expect(login).toMatchObject({ ip: "203.0.113.1", attributes: { authMethod: "password" } });
    expect(JSON.stringify(sent)).not.toContain(email);
    expect(JSON.stringify(sent)).not.toContain(PASSWORD);
  });

  it("marks failed sign-ins for unknown accounts as unknown_user (enumeration)", async () => {
    const email = await signUp();
    await signIn(email, "wrong-password-1", "203.0.113.1");
    await signIn("nobody@example.com", "wrong-password-1", "203.0.113.1");

    const failed = (await events()).filter((e) => e.type === "auth.login.failed");
    expect(failed.map((e) => e.attributes?.reason)).toEqual(["invalid_email_or_password", "unknown_user"]);
    expect(failed[0]).toMatchObject({ outcome: "failed", ip: "203.0.113.1", actor: { emailHash: sha256(email) } });
  });

  it("refuses sign-in once brute force on the account trips (enforce mode)", async () => {
    const email = await signUp();
    for (let i = 0; i < 3; i++) expect(await signIn(email, "wrong-password-1", "203.0.113.2")).toBe(401);
    // Even the right password: the account is blocked for strangers...
    expect(await signIn(email, PASSWORD, "203.0.113.3")).toBe(403);
    // ...but not from an IP the owner signed in from (sign-up signed them in from it).
    expect(await signIn(email, PASSWORD, "198.51.100.9")).toBe(200);
    const sent = await events();
    expect(sent.some((e) => e.type === "detection.brute_force_account")).toBe(true);
  });
});
