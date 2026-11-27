import { auth } from "@/lib/auth";
import { toNextJsHandler } from "better-auth/next-js";
import { requestInfo } from "@pulseward/security/next";
import { security } from "@/lib/security";
import { scrubPath } from "@/lib/sentry-scrub";

const handler = toNextJsHandler(auth);

// Better Auth's rate limiter (X-Retry-After) and the 2FA wrong-code lockout answer 429 before
// any after-hook runs, so they are reported here (other events: src/lib/auth/security-hooks.ts).
function reported(fn: (req: Request) => Promise<Response>) {
  return async (req: Request) => {
    const res = await fn(req);
    if (res.status === 429) {
      const raw = requestInfo(req, security.clientIp, security.country);
      const info = { ...raw, route: scrubPath(raw.route) }; // reset links carry the token in the path
      if (res.headers.has("x-retry-after")) void security.rateLimited({ ...info, limiter: "better-auth" });
      else if (info.route.startsWith("/api/auth/two-factor/verify-")) void security.twoFactorLocked(info);
    }
    return res;
  };
}

export const GET = reported(handler.GET);
export const POST = reported(handler.POST);
