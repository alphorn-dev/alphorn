import { headers } from "next/headers";
import { createSecurity, type Security } from "@pulseward/security";
import { clientCountry, clientIp } from "@pulseward/security/next";
import { clientIp as resolveClientIp } from "./http/client-ip";
import { logger } from "./logger";
import { scrubPath } from "./sentry-scrub";

// Optional Pulseward security SDK. Without PULSEWARD_SECURITY_KEY it stays local-only in
// monitor mode: events go nowhere and nothing is ever blocked. With a key, events go to
// Pulseward and its policy (block lists, enforce mode) applies.
//
// One client per process on globalThis: proxy.ts and the route bundles can be separate module
// instances, and the detection windows must be shared.
const countryHeader = process.env.PULSEWARD_SECURITY_COUNTRY_HEADER;

const g = globalThis as { __pulsewardSecurity?: Security };
export const security = (g.__pulsewardSecurity ??= createSecurity({
  endpoint: process.env.PULSEWARD_SECURITY_ENDPOINT,
  key: process.env.PULSEWARD_SECURITY_KEY,
  service: "alphorn",
  environment: process.env.SENTRY_ENVIRONMENT || process.env.NODE_ENV,
  mode: "monitor", // enforce is switched on in Pulseward, never here
  // The same client IP as the auth and SSE rate limits (TRUSTED_PROXIES, see .env.example).
  clientIp: (h) => {
    const ip = resolveClientIp(h.get("x-forwarded-for"), h.get("x-real-ip"));
    return ip === "unknown" ? undefined : ip;
  },
  // Only a header the edge overwrites, e.g. cf-ipcountry behind Cloudflare.
  ...(countryHeader && { country: (h: Headers) => h.get(countryHeader) }),
  // info, not warn: logger.warn becomes a Sentry issue, and an unreachable Pulseward must not page.
  // A refused key (401/403/404) is a configuration error that needs fixing, so that one warns.
  logger: {
    warn: (msg, meta) =>
      ([401, 403, 404].includes(meta?.status as number) ? logger.warn : logger.info)(
        { component: "security", ...meta },
        msg,
      ),
  },
}));

/** Client IP, country and current path for events from server actions and server components. */
export async function requestContext() {
  const h = await headers();
  return {
    ip: clientIp(h, security.clientIp),
    country: clientCountry(h, security.country),
    route: scrubPath(h.get("x-pathname") ?? "") || undefined,
  };
}

/** An admin mutation of project data (role, delete, keys, security settings). */
export async function reportAdminAction(
  userId: string,
  action: string,
  target: string,
  severity?: "low" | "medium" | "high",
): Promise<void> {
  void security.adminAction({ userId, action, target, severity, ...(await requestContext()) });
}
