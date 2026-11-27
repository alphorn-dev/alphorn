import { APIError, type createAuthMiddleware } from "better-auth/api";
import { NextResponse, type NextRequest } from "next/server";
import { clientCountry, clientIp, requestInfo } from "@pulseward/security/next";
import type { LocalRule } from "@pulseward/security";
import { prisma } from "../db";
import { security } from "../security";
import { endpointSucceeded } from "./second-factor";
import { scrubPath } from "../sentry-scrub";

// Better Auth <-> Pulseward security SDK (src/lib/security.ts), wired in ./index.ts. Better
// Auth's own 429s and the 2FA lockout answer before any after-hook runs: those are reported
// by the route handler (src/app/api/auth/[...all]/route.ts).

type Ctx = Parameters<Parameters<typeof createAuthMiddleware>[0]>[0];

const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
const errorCode = (returned: unknown) =>
  str((returned as { body?: { code?: unknown } } | undefined)?.body?.code);

function requestFields(ctx: Ctx) {
  const h = ctx.headers;
  return {
    ip: h ? clientIp(h, security.clientIp) : undefined,
    country: h ? clientCountry(h, security.country) : undefined,
    userAgent: h?.get("user-agent") ?? undefined,
    route: scrubPath(`/api/auth${ctx.path}`),
  };
}

async function userExists(email: string): Promise<boolean> {
  const user = await prisma.user.findUnique({
    where: { email: email.trim().toLowerCase() },
    select: { id: true },
  });
  return !!user;
}

const CODE_RULES: LocalRule[] = ["brute_force_ip", "brute_force_account"];

/** Checked before the endpoint runs. Monitor mode never denies; enforce mode and Pulseward block lists do. */
const GUARDED: Record<string, LocalRule[]> = {
  "/sign-in/email": ["brute_force_ip", "brute_force_account", "credential_stuffing", "enumeration"],
  "/two-factor/verify-totp": CODE_RULES,
  "/two-factor/verify-backup-code": CODE_RULES,
  "/passkey/verify-authentication": ["brute_force_ip"],
  "/reset-password": ["brute_force_ip"],
  // Flood rules block only where named, so a flood never locks anyone out of signing in.
  "/request-password-reset": ["reset_flood", "enumeration"],
  "/sign-up/email": ["signup_flood"],
};

export async function securityBefore(ctx: Ctx): Promise<void> {
  const rules = GUARDED[ctx.path];
  if (!rules) return;
  const { ip, country } = requestFields(ctx);
  const d = await security.check({ ip, country, email: str(ctx.body?.email), rules });
  if (!d.allowed) {
    // The same answer whether or not the account exists. 403, not 429: the route handler
    // reports 429s as Better Auth rate limits and 2FA lockouts.
    throw new APIError("FORBIDDEN", { message: "Too many attempts. Try again later." });
  }
}

/** Member and invitation changes (they also arrive here from the settings server actions via auth.api). */
const ORG_ADMIN_PATHS = new Set([
  "/organization/invite-member",
  "/organization/cancel-invitation",
  "/organization/remove-member",
  "/organization/update-member-role",
]);

/** Runs after every Better Auth route, success or failure. Events are fire and forget; only a
 * failed sign-in or a reset request costs one extra user lookup (for enumeration detection). */
export async function securityAfter(ctx: Ctx): Promise<void> {
  const returned = ctx.context.returned;
  const ok = endpointSucceeded(returned);
  const code = errorCode(returned);
  const req = requestFields(ctx);
  const userId = (ctx.context.session ?? ctx.context.newSession)?.user.id;
  const f = { ...req, userId };
  const email = str(ctx.body?.email);

  switch (ctx.path) {
    case "/sign-in/email":
      // Success is reported when the session is created (reportSignIn).
      if (!ok) {
        const unknown =
          code === "INVALID_EMAIL_OR_PASSWORD" && email && !(await userExists(email));
        const reason = unknown ? "unknown_user" : (code?.toLowerCase() ?? "failed");
        void security.loginFailed({ ...req, email, reason });
      }
      return;
    case "/passkey/verify-authentication":
      if (!ok) void security.loginFailed({ ...req, reason: "passkey" });
      return;
    case "/sign-out":
      if (ok) void security.logout(f);
      return;
    case "/request-password-reset":
      // Answered the same either way; the reason only feeds enumeration detection.
      if (email) {
        const reason = (await userExists(email)) ? undefined : "unknown_user";
        void security.passwordResetRequested({ ...req, email, reason });
      }
      return;
    case "/reset-password":
      if (ok) void security.passwordResetSucceeded(req);
      else if (code === "INVALID_TOKEN") void security.passwordResetFailed({ ...req, reason: "invalid_token" });
      return;
    case "/change-password":
      if (ok) void security.passwordChanged(f);
      // A wrong current password is a failed credential check (counts toward brute force).
      else if (code === "INVALID_PASSWORD")
        void security.loginFailed({ ...f, email: ctx.context.session?.user.email, reason: "change_password" });
      return;
    case "/change-email":
      if (ok) void security.emailChanged(f);
      return;
    case "/two-factor/verify-totp":
    case "/two-factor/verify-backup-code":
      if (ok) void security.twoFactorSucceeded(f);
      else void security.twoFactorFailed({ ...f, reason: code?.toLowerCase() ?? "invalid_code" });
      return;
    case "/two-factor/enable":
      if (ok) void security.twoFactorEnabled(f);
      return;
    case "/two-factor/disable":
      if (ok) void security.twoFactorDisabled(f);
      return;
    case "/passkey/verify-registration":
      if (ok) void security.passkeyAdded(f);
      return;
    case "/passkey/delete-passkey":
      if (ok) void security.passkeyRemoved(f);
      return;
  }

  if (ctx.path.startsWith("/organization/")) {
    const orgId = str(ctx.body?.organizationId);
    if (ok && userId && ORG_ADMIN_PATHS.has(ctx.path)) {
      const role = str(ctx.body?.role);
      void security.adminAction({
        ...f,
        action: ctx.path.slice("/organization/".length),
        target: `organization:${orgId ?? "active"}`,
        severity: ctx.path === "/organization/update-member-role" && role === "owner" ? "high" : "medium",
        attributes: role ? { role } : undefined,
      });
    } else if (!ok && returned instanceof APIError && returned.statusCode === 403) {
      void security.accessDenied({ ...f, permission: ctx.path });
    }
  }
}

/** How each session-creating route signs in. Other session creations (2FA, password change) are not sign-ins. */
const SIGN_IN_METHODS: Record<string, (ctx: Ctx) => string | undefined> = {
  "/sign-in/email": () => "password",
  "/sign-up/email": () => "password",
  "/verify-email": () => "email_link",
  "/passkey/verify-authentication": () => "passkey",
  "/sign-in/social": (ctx) => str(ctx.body?.provider),
  "/callback/:id": (ctx) => str(ctx.params?.id),
};

/** databaseHooks.session.create.after: the reliable sign-in success, whatever the method. */
export async function reportSignIn(userId: string, ctx: Ctx | null | undefined): Promise<void> {
  const method = ctx && SIGN_IN_METHODS[ctx.path];
  if (!ctx || !method) return;
  // The email lets the SDK remember this IP for the account, so failed sign-ins by a stranger
  // can never lock the owner out (brute_force_account spares known IPs).
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
  void security.loginSucceeded({
    ...requestFields(ctx),
    userId,
    email: user?.email,
    authMethod: method(ctx) ?? "sso",
  });
}

/** databaseHooks.user.create.after: every sign-up path (email, social, OIDC). */
export function reportSignUp(user: { id: string; email: string }, ctx: Ctx | null | undefined): void {
  void security.signup({ ...(ctx ? requestFields(ctx) : {}), userId: user.id, email: user.email });
}

/**
 * databaseHooks.session.create.before: every sign-in method (password, passkey, social, OIDC,
 * email link) ends in a session, so the Pulseward block list is checked here with the user's id
 * and email. Only the policy lists apply here (rules: []): the per-route rules run in securityBefore.
 */
export async function assertSignInAllowed(userId: string, ctx: Ctx | null | undefined): Promise<void> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
  const { ip, country } = ctx ? requestFields(ctx) : { ip: undefined, country: undefined };
  const d = await security.check({ ip, country, userId, email: user?.email, rules: [] });
  if (!d.allowed) throw new APIError("FORBIDDEN", { message: "Too many attempts. Try again later." });
}

const SESSION_COOKIES = ["better-auth.session_token", "better-auth.session_data", "better-auth.dont_remember"].flatMap(
  (n) => [n, `__Secure-${n}`],
);

/**
 * The signed-in user for the proxy's guard (proxy.ts), so Pulseward's account actions reach live
 * sessions. One session lookup, and only while the policy names an account at all.
 */
export async function signedInUser(request: NextRequest) {
  const p = security.policy;
  if (!p.blocklist.some((e) => e.kind === "account") && !p.stepUp.length) return null;
  const raw = (request.cookies.get("__Secure-better-auth.session_token") ?? request.cookies.get("better-auth.session_token"))?.value;
  if (!raw) return null;
  // Better Auth's cookie is "<token>.<signature>"; the token alone finds the session.
  const value = decodeURIComponent(raw);
  const dot = value.lastIndexOf(".");
  const token = dot > 0 ? value.slice(0, dot) : value;
  const s = await prisma.session.findUnique({
    where: { token },
    select: { userId: true, createdAt: true, expiresAt: true, user: { select: { email: true } } },
  });
  if (!s || s.expiresAt <= new Date()) return null;
  return { userId: s.userId, email: s.user.email, sessionCreatedAt: s.createdAt };
}

/** A blocked account, or "Require new sign-in" in Pulseward: end every session of the user. */
export async function signOutUser(request: NextRequest, user: { userId?: string }): Promise<Response> {
  if (user.userId) {
    await prisma.session.deleteMany({ where: { userId: user.userId } });
    void security.sessionRevoked({ ...requestInfo(request, security.clientIp, security.country), userId: user.userId, reason: "pulseward" });
  }
  const api = request.nextUrl.pathname.startsWith("/api/");
  const res = api
    ? NextResponse.json({ error: "Signed out" }, { status: 401 })
    : NextResponse.redirect(new URL("/sign-in", request.url));
  for (const name of SESSION_COOKIES) res.cookies.set(name, "", { path: "/", maxAge: 0, secure: name.startsWith("__Secure-") });
  return res;
}
