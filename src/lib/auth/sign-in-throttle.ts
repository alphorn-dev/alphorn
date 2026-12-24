import { createHash } from "crypto";
import { APIError } from "better-auth/api";
import { enforceRateLimit, RateLimitError } from "../rate-limit";

// Password sign-ins per email address. Two limits: per email and client IP, so one client
// cannot lock somebody else out, and per email over all IPs, because Better Auth's own limit
// is per client IP, which a client can vary when no proxy overwrites X-Forwarded-For.
export const SIGN_IN_ATTEMPTS_PER_IP = 10;
export const SIGN_IN_ATTEMPTS = 50;
export const SIGN_IN_WINDOW_MS = 10 * 60_000;

/**
 * The longest window any enforceRateLimit() caller uses. Better Auth's limiter shares the
 * RateLimit table and deletes every row older than its own longest window, so ./index.ts
 * configures it with this one. tests/unit/auth-rate-limit-window.test.ts checks all callers.
 */
export const LONGEST_RATE_LIMIT_WINDOW_MS = 60 * 60_000;

/**
 * [per email and IP, per email]. Hashed, so the RateLimit table holds no email or IP
 * addresses; the same for every spelling of the email.
 */
export function signInThrottleKeys(email: string, ip: string): [string, string] {
  const hash = (value: string) => createHash("sha256").update(value).digest("hex");
  const normalized = email.trim().toLowerCase();
  return [`app:signInEmailIp:${hash(`${normalized}|${ip}`)}`, `app:signInEmail:${hash(normalized)}`];
}

/** Counts every attempt, whether or not the account exists, so the answer reveals nothing. */
export async function throttleSignIn(email: string, ip: string): Promise<void> {
  const [perIp, perEmail] = signInThrottleKeys(email, ip);
  try {
    // Per IP first: an attempt it refuses does not use up the email's shared budget.
    await enforceRateLimit(perIp, SIGN_IN_ATTEMPTS_PER_IP, SIGN_IN_WINDOW_MS);
    await enforceRateLimit(perEmail, SIGN_IN_ATTEMPTS, SIGN_IN_WINDOW_MS);
  } catch (err) {
    if (!(err instanceof RateLimitError)) throw err;
    // The same answer as Better Auth's own rate limiter.
    throw new APIError(
      "TOO_MANY_REQUESTS",
      { message: "Too many requests. Please try again later." },
      { "X-Retry-After": Math.ceil(err.retryAfterMs / 1000).toString() },
    );
  }
}
