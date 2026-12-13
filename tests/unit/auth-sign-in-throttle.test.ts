import { beforeEach, describe, expect, it, vi } from "vitest";

const counts = new Map<string, number>();
vi.mock("@/lib/db", () => ({ prisma: {} }));
vi.mock("@/lib/rate-limit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/rate-limit")>();
  return {
    ...actual,
    // In-memory stand-in for the Postgres counter: fixed window, rejects past the limit.
    enforceRateLimit: vi.fn(async (key: string, limit: number, windowMs: number) => {
      const n = (counts.get(key) ?? 0) + 1;
      counts.set(key, n);
      if (n > limit) throw new actual.RateLimitError(windowMs);
    }),
  };
});

const { SIGN_IN_ATTEMPTS, SIGN_IN_WINDOW_MS, signInThrottleKey, throttleSignIn } = await import(
  "@/lib/auth/sign-in-throttle"
);
const { enforceRateLimit } = await import("@/lib/rate-limit");

describe("password sign-in throttle", () => {
  beforeEach(() => counts.clear());

  it("keys on the normalized email, hashed", () => {
    const key = signInThrottleKey("alice@example.com");
    expect(signInThrottleKey("  Alice@Example.COM ")).toBe(key);
    expect(signInThrottleKey("bob@example.com")).not.toBe(key);
    expect(key).not.toContain("alice");
    expect(key).toMatch(/^app:signInEmail:[0-9a-f]{64}$/);
  });

  it("allows 10 attempts per 10 minutes, then answers 429", async () => {
    expect(SIGN_IN_ATTEMPTS).toBe(10);
    expect(SIGN_IN_WINDOW_MS).toBe(10 * 60_000);
    for (let i = 0; i < SIGN_IN_ATTEMPTS; i++) await throttleSignIn("Alice@example.com");
    expect(enforceRateLimit).toHaveBeenCalledWith(
      signInThrottleKey("alice@example.com"),
      SIGN_IN_ATTEMPTS,
      SIGN_IN_WINDOW_MS,
    );

    const err = await throttleSignIn(" alice@EXAMPLE.com").catch((e) => e);
    expect(err).toMatchObject({
      statusCode: 429,
      body: { message: "Too many requests. Please try again later." },
      headers: { "X-Retry-After": "600" },
    });

    // Another account is unaffected.
    await expect(throttleSignIn("bob@example.com")).resolves.toBeUndefined();
  });

  it("rethrows anything but a rate-limit rejection", async () => {
    vi.mocked(enforceRateLimit).mockRejectedValueOnce(new Error("db down"));
    await expect(throttleSignIn("alice@example.com")).rejects.toThrow("db down");
  });
});
