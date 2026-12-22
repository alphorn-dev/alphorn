import { readdirSync, readFileSync } from "fs";
import path from "path";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ prisma: {} }));

const { auth } = await import("@/lib/auth");
const { LONGEST_RATE_LIMIT_WINDOW_MS, SIGN_IN_WINDOW_MS } = await import("@/lib/auth/sign-in-throttle");
const { CHANNEL_RATE_LIMITS } = await import("@/worker/deliver");

const SRC = path.resolve(__dirname, "../../src");

// Window arguments that are not plain numbers. Add a new constant here with its value.
const NAMED_WINDOWS: Record<string, number> = {
  SIGN_IN_WINDOW_MS,
};

function windowMs(expression: string): number {
  if (expression in NAMED_WINDOWS) return NAMED_WINDOWS[expression];
  if (!/^[\d_]+( \* [\d_]+)*$/.test(expression)) throw new Error(`Unknown rate limit window: ${expression}`);
  return expression.split(" * ").reduce((product, n) => product * Number(n.replaceAll("_", "")), 1);
}

/** The window argument (the last one) of every enforceRateLimit() call in src/ (not mentions in comments). */
function callerWindows(): { file: string; expression: string }[] {
  return readdirSync(SRC, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.tsx?$/.test(file) && !file.startsWith("generated") && file !== path.join("lib", "rate-limit.ts"))
    .flatMap((file) =>
      [...readFileSync(path.join(SRC, file), "utf8").matchAll(/\benforceRateLimit\((?!\))([\s\S]*?)\);/g)].map((m) => ({
        file,
        expression: m[1].trim().replace(/,$/, "").split(",").at(-1)!.trim(),
      })),
    );
}

describe("Better Auth's cleanup of the shared RateLimit table", () => {
  it("LONGEST_RATE_LIMIT_WINDOW_MS covers every enforceRateLimit() caller", () => {
    const callers = callerWindows();
    expect(callers.length).toBeGreaterThanOrEqual(7);
    for (const { file, expression } of callers) {
      expect(windowMs(expression), `${file}: ${expression}`).toBeLessThanOrEqual(LONGEST_RATE_LIMIT_WINDOW_MS);
    }
    // reserveSlot() shares the table; its windows come from here.
    for (const [type, { windowMs }] of Object.entries(CHANNEL_RATE_LIMITS)) {
      expect(windowMs, type).toBeLessThanOrEqual(LONGEST_RATE_LIMIT_WINDOW_MS);
    }
  });

  it("keeps the app's counters and changes no endpoint's own limit", async () => {
    const db: Record<string, Record<string, unknown>[]> = { user: [], session: [], account: [], verification: [], rateLimit: [] };
    const server = betterAuth({
      baseURL: "http://localhost:3000",
      secret: "x".repeat(40),
      database: memoryAdapter(db),
      emailAndPassword: { enabled: true },
      rateLimit: auth.options.rateLimit,
    });
    const call = (endpoint: string, init?: RequestInit) =>
      server.handler(
        new Request(`http://localhost:3000/api/auth${endpoint}`, { ...init, headers: { "x-forwarded-for": "203.0.113.9" } }),
      );

    db.rateLimit.push(
      { id: "1", key: "app:hour", count: 1, lastRequest: Date.now() - LONGEST_RATE_LIMIT_WINDOW_MS + 60_000 },
      { id: "2", key: "app:expired", count: 1, lastRequest: Date.now() - LONGEST_RATE_LIMIT_WINDOW_MS - 1000 },
      // Its rolled-over window starts the cleanup.
      { id: "3", key: "203.0.113.9|/ok", count: 1, lastRequest: Date.now() - 11_000 },
    );
    expect((await call("/ok")).status).toBe(200);
    expect(db.rateLimit.map((r) => r.key)).toEqual(["app:hour", "203.0.113.9|/ok"]);

    // Better Auth's defaults: 100 requests, 3 on sign-in paths, per 10 seconds.
    for (let i = 0; i < 99; i++) expect((await call("/ok")).status).toBe(200);
    const general = await call("/ok");
    expect([general.status, general.headers.get("X-Retry-After")]).toEqual([429, "10"]);
    for (let i = 0; i < 3; i++) expect((await call("/sign-in/email", { method: "POST" })).status).not.toBe(429);
    const signIn = await call("/sign-in/email", { method: "POST" });
    expect([signIn.status, signIn.headers.get("X-Retry-After")]).toEqual([429, "10"]);
  });
});
