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

const { SIGN_IN_ATTEMPTS, SIGN_IN_ATTEMPTS_PER_IP, SIGN_IN_WINDOW_MS, signInThrottleKeys, throttleSignIn } =
  await import("@/lib/auth/sign-in-throttle");
const { enforceRateLimit } = await import("@/lib/rate-limit");

const tooMany = {
  statusCode: 429,
  body: { message: "Too many requests. Please try again later." },
  headers: { "X-Retry-After": "600" },
};

describe("password sign-in throttle", () => {
  beforeEach(() => counts.clear());

  it("keys on the normalized email (and IP), hashed", () => {
    const [perIp, perEmail] = signInThrottleKeys("alice@example.com", "203.0.113.7");
    expect(signInThrottleKeys("  Alice@Example.COM ", "203.0.113.7")).toEqual([perIp, perEmail]);
    // Another IP: its own per-IP key, the same per-email key.
    const [otherIp, sameEmail] = signInThrottleKeys("alice@example.com", "203.0.113.8");
    expect(otherIp).not.toBe(perIp);
    expect(sameEmail).toBe(perEmail);
    expect(signInThrottleKeys("bob@example.com", "203.0.113.7")[1]).not.toBe(perEmail);

    expect(perIp).toMatch(/^app:signInEmailIp:[0-9a-f]{64}$/);
    expect(perEmail).toMatch(/^app:signInEmail:[0-9a-f]{64}$/);
    expect(perIp + perEmail).not.toMatch(/alice|203\.0/);
  });

  it("allows 10 attempts per email and IP in 10 minutes, then answers 429 for that IP only", async () => {
    expect([SIGN_IN_ATTEMPTS_PER_IP, SIGN_IN_ATTEMPTS, SIGN_IN_WINDOW_MS]).toEqual([10, 50, 600_000]);
    for (let i = 0; i < 10; i++) await throttleSignIn("Alice@example.com", "203.0.113.7");
    expect(await throttleSignIn(" alice@EXAMPLE.com", "203.0.113.7").catch((e) => e)).toMatchObject(tooMany);

    // The account's owner on another IP still gets in, and so does another account on this IP.
    await expect(throttleSignIn("alice@example.com", "198.51.100.1")).resolves.toBeUndefined();
    await expect(throttleSignIn("bob@example.com", "203.0.113.7")).resolves.toBeUndefined();
  });

  it("does not let one hammering IP use up the email's shared budget", async () => {
    const [, perEmail] = signInThrottleKeys("alice@example.com", "203.0.113.7");
    for (let i = 0; i < 200; i++) await throttleSignIn("alice@example.com", "203.0.113.7").catch(() => {});
    expect(counts.get(perEmail)).toBe(10);
  });

  it("caps an email at 50 attempts over all IPs", async () => {
    for (let i = 0; i < 50; i++) await throttleSignIn("alice@example.com", `198.51.100.${i}`);
    expect(await throttleSignIn("alice@example.com", "192.0.2.99").catch((e) => e)).toMatchObject(tooMany);
  });

  it("rethrows anything but a rate-limit rejection", async () => {
    vi.mocked(enforceRateLimit).mockRejectedValueOnce(new Error("db down"));
    await expect(throttleSignIn("alice@example.com", "203.0.113.7")).rejects.toThrow("db down");
  });
});
