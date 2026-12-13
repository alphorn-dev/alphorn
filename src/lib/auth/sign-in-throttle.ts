import { createHash } from "crypto";
import { APIError } from "better-auth/api";
import { enforceRateLimit, RateLimitError } from "../rate-limit";

// Password sign-ins per email address, whatever IP they come from: Better Auth's own limit is
// per client IP, which a client can vary when no proxy overwrites X-Forwarded-For.
export const SIGN_IN_ATTEMPTS = 10;
export const SIGN_IN_WINDOW_MS = 10 * 60_000;

/** Hashed, so the RateLimit table holds no email addresses; the same for every spelling. */
export function signInThrottleKey(email: string): string {
  const hash = createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
  return `app:signInEmail:${hash}`;
}

/** Counts every attempt, whether or not the account exists, so the answer reveals nothing. */
export async function throttleSignIn(email: string): Promise<void> {
  try {
    await enforceRateLimit(signInThrottleKey(email), SIGN_IN_ATTEMPTS, SIGN_IN_WINDOW_MS);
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
