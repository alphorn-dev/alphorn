import { APIError, getSessionFromCtx, type createAuthMiddleware } from "better-auth/api";
import { NextResponse, type NextRequest } from "next/server";
import { clientCountry, clientIp, requestInfo } from "@pulseward/security/next";
import type { LocalRule } from "@pulseward/security";
import { prisma } from "../db";
import { security } from "../security";
import { recordAudit } from "../audit";
import { logger } from "../logger";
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
  await stashPrevious(ctx);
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

type Row = Record<string, unknown>;
type Audit = Omit<Parameters<typeof recordAudit>[0], "actor" | "context" | "pulseward" | "severity">;

/** The value an org change overwrites (old role, old name), read in securityBefore for the audit `from`.
 * Keyed by the per-request context object both hooks share. */
const previous = new WeakMap<object, string>();

async function stashPrevious(ctx: Ctx): Promise<void> {
  const body = (ctx.body ?? {}) as Row;
  const memberId = ctx.path === "/organization/update-member-role" && str(body.memberId);
  // ponytail: without organizationId (the active project) the row keeps only `to`.
  const orgId =
    ctx.path === "/organization/update" && (body.data as Row | undefined)?.name !== undefined && str(body.organizationId);
  if (!memberId && !orgId) return;
  // Runs before the endpoint's own checks: read only inside the caller's projects.
  const session = await getSessionFromCtx(ctx);
  if (!session) return;
  const mine = { members: { some: { userId: session.user.id } } };
  const from = memberId
    ? (await prisma.member.findFirst({ where: { id: memberId, organization: mine }, select: { role: true } }))?.role
    : (await prisma.organization.findFirst({ where: { id: orgId as string, ...mine }, select: { name: true } }))?.name;
  if (from !== undefined) previous.set(ctx.context, from);
}

async function memberTarget(m: Row) {
  const userId = String(m.userId);
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { name: true } });
  return { type: "user", id: userId, name: user?.name };
}

/**
 * The audit row for a successful organization change, from what the endpoint returned. Only
 * this hook writes these rows: the settings server actions reach the same endpoints via auth.api.
 */
const ORG_AUDIT: Record<string, (r: Row, body: Row, from: string | undefined) => Promise<Audit[]>> = {
  "/organization/invite-member": async (r) => [
    {
      orgId: String(r.organizationId),
      action: "member.invite",
      target: { type: "invitation", id: String(r.id), name: String(r.email) },
      metadata: { role: String(r.role) },
    },
  ],
  "/organization/cancel-invitation": async (r) => [
    { orgId: String(r.organizationId), action: "invitation.cancel", target: { type: "invitation", id: String(r.id) } },
  ],
  "/organization/remove-member": async (r) => {
    const m = r.member as Row;
    return [
      { orgId: String(m.organizationId), action: "member.remove", target: await memberTarget(m), metadata: { role: String(m.role) } },
    ];
  },
  "/organization/update-member-role": async (r, _body, from) => [
    {
      orgId: String(r.organizationId),
      action: "member.role.update",
      target: await memberTarget(r),
      metadata: { ...(from !== undefined && { from }), to: String(r.role) },
    },
  ],
  "/organization/accept-invitation": async (r) => {
    const m = r.member as Row;
    return [
      {
        orgId: String(m.organizationId),
        action: "member.join",
        target: await memberTarget(m),
        metadata: { via: "invitation", role: String(m.role) },
      },
    ];
  },
  "/organization/leave": async (r) => [
    { orgId: String(r.organizationId), action: "member.leave", target: await memberTarget(r), metadata: { role: String(r.role) } },
  ],
  "/organization/update": async (r, body, from) => {
    const data = (body.data ?? {}) as Row;
    const target = { type: "project", id: String(r.id), name: str(r.name) };
    // The endpoint's other fields, by name: `data` is the raw body, unknown keys included.
    const changed = ["slug", "logo", "metadata"].filter((k) => data[k] !== undefined);
    const rows: Audit[] = [];
    if (data.name !== undefined) {
      rows.push({
        orgId: target.id,
        action: "project.rename",
        target,
        metadata: { ...(from !== undefined && { from }), to: String(data.name) },
      });
    }
    if (changed.length) rows.push({ orgId: target.id, action: "project.settings.update", target, metadata: { changed } });
    return rows;
  },
};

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
    const audit = ORG_AUDIT[ctx.path];
    if (ok && userId && audit) {
      const role = str(ctx.body?.role);
      // Pulseward keeps today's event names for the admin paths; the others are new events.
      const legacy = ORG_ADMIN_PATHS.has(ctx.path);
      // The change has committed: a failure building or writing the audit row must not turn it into a 500.
      try {
        for (const row of await audit(returned as Row, (ctx.body ?? {}) as Row, previous.get(ctx.context))) {
          await recordAudit({
            ...row,
            actor: { type: "user", userId },
            context: req,
            ...(legacy && {
              severity: ctx.path === "/organization/update-member-role" && role === "owner" ? "high" : "medium",
              pulseward: {
                action: ctx.path.slice("/organization/".length),
                target: `organization:${orgId ?? "active"}`,
                attributes: role ? { role } : undefined,
              },
            }),
          });
        }
      } catch (err) {
        logger.error({ component: "audit", orgId, path: ctx.path, err }, "Audit log row for organization change failed");
      }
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
  // The email lets the SDK remember this IP for the account, so failed sign-ins by a stranger
  // can never lock the owner out (brute_force_account spares known IPs).
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true, disabledAt: true } });
  // Runs after the session committed: a sign-in that passed assertSignInAllowed just before an
  // admin locked the account, and committed after lockUser deleted the sessions, ends here.
  if (user?.disabledAt) {
    await prisma.session.deleteMany({ where: { userId } });
    return;
  }
  const method = ctx && SIGN_IN_METHODS[ctx.path];
  if (!ctx || !method) return;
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

const signInBlocked = () =>
  new APIError("FORBIDDEN", {
    code: "SIGN_IN_BLOCKED",
    message: "Sign-in is not allowed for this account. Contact your administrator.",
  });

/**
 * databaseHooks.session.create.before: every sign-in method (password, passkey, social, OIDC,
 * email link, 2FA completion) ends in a session, so an account locked by an instance admin
 * (User.disabledAt) and the Pulseward block list are checked here with the user's id and email.
 * Only the policy lists apply here (rules: []): the per-route rules run in securityBefore.
 */
export async function assertSignInAllowed(userId: string, ctx: Ctx | null | undefined): Promise<void> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true, disabledAt: true } });
  // The user already proved who they are, so naming the block reveals nothing. The code makes the
  // OAuth callback redirect to the sign-in page (onAPIError.errorURL) instead of failing raw.
  if (user?.disabledAt) throw signInBlocked();
  const { ip, country } = ctx ? requestFields(ctx) : { ip: undefined, country: undefined };
  const d = await security.check({ ip, country, userId, email: user?.email, rules: [] });
  if (!d.allowed) throw signInBlocked();
}

const SESSION_COOKIES = ["better-auth.session_token", "better-auth.session_data", "better-auth.dont_remember"].flatMap(
  (n) => [n, `__Secure-${n}`],
);

/**
 * A blocked account, or "Require new sign-in" in Pulseward: end this session and the user's older
 * ones. Newer sessions may be the sign-in "Require new sign-in" asked for; under a block each is
 * ended on its own next request (and assertSignInAllowed refuses new ones).
 */
export async function signOutUser(
  request: NextRequest,
  user: { userId?: string; sessionCreatedAt?: Date | string | number | null },
): Promise<Response> {
  if (user.userId) {
    await prisma.session.deleteMany({
      where: { userId: user.userId, ...(user.sessionCreatedAt != null && { createdAt: { lte: new Date(user.sessionCreatedAt) } }) },
    });
    void security.sessionRevoked({ ...requestInfo(request, security.clientIp, security.country), userId: user.userId, reason: "pulseward" });
  }
  const api = request.nextUrl.pathname.startsWith("/api/");
  const res = api
    ? NextResponse.json({ error: "Signed out" }, { status: 401 })
    : NextResponse.redirect(new URL("/sign-in", request.url), 303); // 303: a server action POST follows it as GET
  for (const name of SESSION_COOKIES) res.cookies.set(name, "", { path: "/", maxAge: 0, secure: name.startsWith("__Secure-") });
  return res;
}
