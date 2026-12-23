import { betterAuth } from "better-auth";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { organization } from "better-auth/plugins/organization";
import { twoFactor } from "better-auth/plugins/two-factor";
import { genericOAuth } from "better-auth/plugins/generic-oauth";
import { passkey } from "@better-auth/passkey";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { prisma } from "../db";
import { logger } from "../logger";
import { isMailerConfigured, sendMail } from "../email/mailer";
import { oidcProviderId, sessionSatisfies2FA } from "./two-factor-policy";
import { secondFactorAfter, secondFactorBefore } from "./second-factor-hooks";
import { PASSKEY_SIGN_IN_PATH, SSO_SIGN_IN_PATHS } from "./second-factor";
import { canCreateUser, isInvitationSenderActive } from "./signup";
import { instanceAdminEmails } from "./instance-admin";
import { LONGEST_RATE_LIMIT_WINDOW_MS, throttleSignIn } from "./sign-in-throttle";
import { microsoftEmailVerified } from "./microsoft-email";
import { NO_PROVIDER_TOKENS } from "./provider-tokens";
import { clientIp } from "../http/client-ip";
import { enforceRateLimit, RateLimitError } from "../rate-limit";
import { assertSignInAllowed, reportSignIn, reportSignUp, securityAfter, securityBefore } from "./security-hooks";
import { FREE_PROJECT_LIMIT } from "../billing/plans";
import { atFreeProjectLimit, exceedsFreeProjectLimit, NEW_OWNER_AT_LIMIT, undoExcessProject } from "./free-project-limit";
import { truncate } from "@/channels/truncate";
import { errorLogFields, isExternalDeliveryError } from "@/channels/errors";
import {
  verificationEmailTemplate,
  existingAccountEmailTemplate,
  invitationEmailTemplate,
  passwordResetEmailTemplate,
} from "../email/templates";

const mailerReady = isMailerConfigured();

const trustedProxies = process.env.TRUSTED_PROXIES?.split(",")
  .map((p) => p.trim())
  .filter(Boolean);

// The .env.example placeholder is public: a secret left at it lets anyone
// forge what Better Auth and the webhook loop guard sign with it.
if (
  process.env.NODE_ENV === "production" &&
  process.env.BETTER_AUTH_SECRET === "change-me-to-a-random-string"
) {
  throw new Error("BETTER_AUTH_SECRET is still the .env.example placeholder. Generate one with: openssl rand -base64 32");
}

// Warnings only: installs that start today must keep starting.
if (process.env.NODE_ENV === "production") {
  if ((process.env.BETTER_AUTH_SECRET ?? "").length < 32) {
    logger.warn({ component: "auth" }, "BETTER_AUTH_SECRET is shorter than 32 characters. Generate one with: openssl rand -base64 32");
  }
  if (!process.env.BETTER_AUTH_URL) {
    logger.warn({ component: "auth" }, "BETTER_AUTH_URL is not set: verification, reset and invitation links cannot be built");
  }
  const smtpVars = ["SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASS", "SMTP_FROM"];
  // USER and PASS are optional, but only as a pair.
  const required = process.env.SMTP_USER || process.env.SMTP_PASS ? smtpVars : ["SMTP_HOST", "SMTP_PORT", "SMTP_FROM"];
  const missing = required.filter((name) => !process.env[name]);
  if (smtpVars.some((name) => process.env[name]) && missing.length > 0) {
    logger.warn(
      { component: "mailer", missing: missing.join(",") },
      "SMTP is only partly configured, so no email is sent and users sign up unverified",
    );
  }
  if (!trustedProxies) {
    logger.warn(
      { component: "auth" },
      "TRUSTED_PROXIES is not set: client IPs are taken from X-Forwarded-For / X-Real-IP as sent, so per-IP rate limits only hold if your proxy overwrites them",
    );
  }
}

function requireBaseUrl(): string {
  const url = process.env.BETTER_AUTH_URL;
  if (!url) {
    throw new Error(
      "BETTER_AUTH_URL is required (used for verification, reset, and invitation links).",
    );
  }
  return url;
}

async function trySendMail(
  label: string,
  to: string,
  subject: string,
  html: string,
): Promise<void> {
  try {
    const messageId = await sendMail(to, subject, html);
    // Accepted is not delivered: the Message-ID finds the mail in the SMTP provider's log.
    logger.info({ component: "mailer", label, messageId }, "Email accepted by the SMTP server");
  } catch (err) {
    // Not err.message: SMTP rejections usually quote the recipient address.
    logger.error({ component: "mailer", label, ...errorLogFields(err) }, "Failed to send email");
    throw err;
  }
}

function assertStrongPassword(email: string, password: string): void {
  if (password.toLowerCase() === email.toLowerCase()) {
    throw new APIError("BAD_REQUEST", {
      message: "Password must not be the same as your email address.",
    });
  }
  const localPart = email.split("@")[0]?.toLowerCase();
  if (localPart && localPart.length >= 4 && password.toLowerCase().includes(localPart)) {
    throw new APIError("BAD_REQUEST", {
      message: "Password must not contain your email address.",
    });
  }
}

// Organization endpoints a user may call for a project whose 2FA requirement
// they do not meet yet: they act on the user's own memberships, not on the
// project's data.
const ORG_PATHS_WITHOUT_2FA = new Set([
  "/organization/create",
  "/organization/list",
  "/organization/check-slug",
  "/organization/accept-invitation",
  "/organization/reject-invitation",
  "/organization/get-invitation",
  "/organization/list-user-invitations",
]);

type OrgCtx = Parameters<typeof getSessionFromCtx>[0];

/** Verification row that notes which session requested an email change. */
export const emailChangeKey = (userId: string, newEmail: string) => `email-change:${userId}:${newEmail}`;

/**
 * The link that confirms a new email address needs a session of that user, and the session that
 * requested it (noted by requestEmailChange()) must still exist. Better Auth checks neither, so a
 * change requested by someone who has since been signed out (new password, "sign out all other
 * devices") would still hand them the account, at the latest when they get the user to open the
 * link. The payload is read unverified: this only adds a refusal, the endpoint checks the signature.
 */
async function assertEmailChangeSession(ctx: Parameters<Parameters<typeof createAuthMiddleware>[0]>[0]): Promise<void> {
  let claims: { updateTo?: unknown; userId?: unknown } | null;
  try {
    claims = JSON.parse(Buffer.from(String(ctx.query?.token).split(".")[1] ?? "", "base64url").toString());
  } catch {
    return; // not a token: the endpoint refuses it
  }
  if (!claims?.updateTo) return;
  const session = await getSessionFromCtx(ctx, { disableRefresh: true, disableCookieCache: true });
  const request =
    session && session.user.id === claims.userId
      ? await prisma.verification.findUnique({ where: { id: emailChangeKey(session.user.id, String(claims.updateTo)) } })
      : null;
  const requestedBy =
    request &&
    (await prisma.session.findFirst({
      where: { id: request.value, userId: session!.user.id, expiresAt: { gt: new Date() } },
      select: { id: true },
    }));
  if (!requestedBy) throw ctx.redirect("/sign-in?error=email_change_signed_out");
}

// Never matches a project (ids are nanoids): stands in for a slug that resolves to none.
const UNKNOWN_ORG = "~unknown-project~";

/**
 * Every project an organization API call could target. Better Auth's endpoints disagree on
 * precedence (set-active prefers the id, get-full-organization and list-members the slug) and
 * fall back to the active project only when neither is given (`||`, so "" counts as absent).
 * Gates check all candidates, so no precedence or empty-value trick reaches an unchecked one.
 */
async function targetOrgIds(
  ctx: OrgCtx,
  session: { session: Record<string, unknown> },
): Promise<string[]> {
  const body = ctx.body as
    | { organizationId?: unknown; organizationSlug?: unknown; invitationId?: unknown }
    | undefined;
  const query = ctx.query as { organizationId?: unknown; organizationSlug?: unknown } | undefined;
  const str = (v: unknown) => (typeof v === "string" && v ? [v] : []);
  // cancel-invitation takes only an invitation id and acts on the invitation's project.
  if (ctx.path === "/organization/cancel-invitation") {
    const [invitationId] = str(body?.invitationId);
    const invitation = invitationId
      ? await prisma.invitation.findUnique({ where: { id: invitationId }, select: { organizationId: true } })
      : null;
    return [invitation?.organizationId ?? UNKNOWN_ORG];
  }
  const ids = [...str(body?.organizationId), ...str(query?.organizationId)];
  for (const slug of [...str(body?.organizationSlug), ...str(query?.organizationSlug)]) {
    const org = await prisma.organization.findUnique({ where: { slug }, select: { id: true } });
    ids.push(org?.id ?? UNKNOWN_ORG);
  }
  // Endpoints with a body never look at the URL: without a project in the body they act on the
  // active one, whatever the URL names.
  const namedInBody = str(body?.organizationId).length + str(body?.organizationSlug).length > 0;
  if (ids.length === 0 || (body && !namedInBody)) ids.push(...str(session.session.activeOrganizationId));
  return [...new Set(ids)];
}

// The member list and pending invitations hold the email address of everyone in a project.
// Better Auth hands them to any member; in Alphorn only owners and admins see them, as on the
// Members settings page. Members read their own role via get-active-member-role.
const ORG_ADMIN_READ_PATHS = new Set([
  "/organization/get-full-organization",
  "/organization/list-members",
  "/organization/list-invitations",
]);

async function assertOrgAdmin(ctx: OrgCtx): Promise<void> {
  const session = await getSessionFromCtx(ctx);
  if (!session) return; // the endpoint itself rejects unauthenticated calls
  for (const orgId of await targetOrgIds(ctx, session)) {
    const member = await prisma.member.findFirst({
      where: { organizationId: orgId, userId: session.user.id },
      select: { role: true },
    });
    const roles = member?.role.split(",").map((r) => r.trim()) ?? [];
    if (!roles.some((r) => r === "owner" || r === "admin")) {
      throw new APIError("FORBIDDEN", { message: "Only project owners and admins can see members" });
    }
  }
}

const ROLES = new Set(["owner", "admin", "member"]);

/** Role checks across the app compare exactly ("owner"); Better Auth would also store lists ("owner,member"). */
function assertSingleRole(role: unknown): void {
  if (typeof role !== "string" || !ROLES.has(role)) {
    throw new APIError("BAD_REQUEST", { message: "Invalid role" });
  }
}

/** The limit of updateProjectName(), for clients that call Better Auth directly. */
function assertProjectName(name: unknown): void {
  if (typeof name === "string" && name.length > 100) {
    throw new APIError("BAD_REQUEST", { message: "Project name is too long" });
  }
}

/** Invitation emails show the sender's name, so it must not carry a whole message. */
function assertUserName(name: unknown): void {
  if (typeof name === "string" && name.length > 100) {
    throw new APIError("BAD_REQUEST", { message: "Name is too long" });
  }
}

/**
 * Invitations (including resends) send mail with text the sender chose to any address. Runs for
 * the settings server action too, which skips Better Auth's own rate limiter.
 */
async function limitInvitations(ctx: OrgCtx): Promise<void> {
  const session = await getSessionFromCtx(ctx);
  // The project the endpoint acts on: it reads nothing but these two.
  const orgId = ctx.body?.organizationId || session?.session.activeOrganizationId;
  if (!session || typeof orgId !== "string") return;
  // The endpoint refuses anyone else; they must not use up the project's budget.
  const sender = await prisma.member.findFirst({
    where: { organizationId: orgId, userId: session.user.id, role: { in: ["owner", "admin"] } },
    select: { id: true },
  });
  if (!sender) return;
  try {
    await enforceRateLimit(`app:inviteUser:${session.user.id}`, 30, 60 * 60_000);
    await enforceRateLimit(`app:inviteProject:${orgId}`, 60, 60 * 60_000);
  } catch (err) {
    if (!(err instanceof RateLimitError)) throw err;
    throw new APIError(
      "TOO_MANY_REQUESTS",
      { message: `Too many invitations. Try again in ${Math.ceil(err.retryAfterMs / 60_000)} minutes, or share an invite link.` },
      { "X-Retry-After": Math.ceil(err.retryAfterMs / 1000).toString() },
    );
  }
}

async function assertInviterActive(ctx: OrgCtx): Promise<void> {
  const id = (ctx.body as { invitationId?: unknown } | undefined)?.invitationId;
  if (typeof id !== "string") return;
  const invitation = await prisma.invitation.findUnique({
    where: { id },
    select: { organizationId: true, inviterId: true, role: true },
  });
  if (!invitation) return; // the endpoint itself rejects unknown ids
  if (!(await isInvitationSenderActive(invitation))) {
    throw new APIError("FORBIDDEN", { message: "This invitation is no longer valid" });
  }
  if (invitation.role === "owner") {
    const session = await getSessionFromCtx(ctx);
    if (session && (await exceedsFreeProjectLimit(session.user.id, invitation.organizationId))) {
      throw freeProjectLimitReached();
    }
  }
}

const freeProjectLimitReached = () =>
  new APIError("FORBIDDEN", {
    message: `The free plan includes up to ${FREE_PROJECT_LIMIT} projects. Upgrade or delete a project to create another one.`,
  });

async function assertFreeProjectLimit(ctx: OrgCtx): Promise<void> {
  const session = await getSessionFromCtx(ctx);
  if (session && (await atFreeProjectLimit(session.user.id))) throw freeProjectLimitReached();
}

/** Making a member an owner gives them the project; the app's own way is transferOwnership(). */
// ponytail: no lock here or for owner invitations, unlike create and transfer. Both take an extra
// account per project and are not offered in the UI; lock like transferOwnership() if abused.
async function assertNewOwnerLimit(ctx: OrgCtx): Promise<void> {
  const session = await getSessionFromCtx(ctx);
  const memberId = ctx.body?.memberId;
  if (!session || typeof memberId !== "string") return;
  // Runs before the endpoint's own checks: look only inside projects the caller owns.
  const member = await prisma.member.findFirst({
    where: { id: memberId, organization: { members: { some: { userId: session.user.id, role: "owner" } } } },
    select: { userId: true, organizationId: true },
  });
  if (member && (await exceedsFreeProjectLimit(member.userId, member.organizationId))) {
    throw new APIError("FORBIDDEN", { message: NEW_OWNER_AT_LIMIT });
  }
}

/**
 * Enforces the project's `requireTwoFactor` on Better Auth's organization API,
 * which clients can call directly and so bypasses the server-action gate in
 * requireSession().
 */
async function assertOrg2FA(ctx: OrgCtx): Promise<void> {
  const session = await getSessionFromCtx(ctx);
  if (!session) return; // the endpoint itself rejects unauthenticated calls

  const body = ctx.body as { organizationId?: string | null; organizationSlug?: string } | undefined;
  // set-active with organizationId: null clears the active project (resolveActiveOrgId() does
  // this for a locked one). Checked before targetOrgIds(), which treats null as "no id given"
  // and would test the active, locked project instead.
  if (
    ctx.path === "/organization/set-active" &&
    body?.organizationId === null &&
    !body.organizationSlug
  ) {
    return;
  }
  const orgIds = await targetOrgIds(ctx, session);
  const locked = await prisma.organizationSettings.count({
    where: { organizationId: { in: orgIds }, requireTwoFactor: true },
  });
  if (locked === 0) return;
  if (await sessionSatisfies2FA(session)) return;

  throw new APIError("FORBIDDEN", {
    message: "Two-factor authentication is required for this project",
  });
}

const betterAuthLogger = logger.child({ component: "better-auth" });
// Better Auth logs these at error, but they are outcomes of a user's own OAuth sign-in that
// the sign-in page explains, not faults (logger.error becomes a Sentry issue).
const EXPECTED_OAUTH_OUTCOMES = new Set(["account_not_linked", "signup_disabled"]);

export const auth = betterAuth({
  database: prismaAdapter(prisma, {
    provider: "postgresql",
  }),
  logger: {
    level: (process.env.BETTER_AUTH_LOG_LEVEL as "debug" | "info" | "warn" | "error" | undefined) ?? "warn",
    log: (level, message, ...args) => {
      const err = args.find((a) => a instanceof Error);
      const extra = args.find((a) => a && typeof a === "object" && !(a instanceof Error)) as
        | Record<string, unknown>
        | undefined;
      // `err`: the key Pino serializes Errors under. Not for provider errors (SMTP): their
      // message usually quotes the recipient address.
      const errFields = !err ? {} : isExternalDeliveryError(err) ? errorLogFields(err) : { err };
      const bindings = { ...(extra ?? {}), ...errFields };
      // warn goes to info: Better Auth warns on every failed sign-in ("Invalid password",
      // "User not found"), and logger.warn becomes a Sentry issue.
      const fn = level === "error" && !EXPECTED_OAUTH_OUTCOMES.has(message) ? betterAuthLogger.error
        : level === "debug" ? betterAuthLogger.debug
        : betterAuthLogger.info;
      fn(bindings, message);
    },
  },
  advanced: {
    // The client sets X-Forwarded-For itself, so a single value is only the
    // real client IP when a proxy overwrites the header. With TRUSTED_PROXIES,
    // Better Auth walks the chain from the right and skips those proxies, so a
    // spoofed left-most entry can't mint fresh rate-limit buckets.
    ipAddress: trustedProxies
      ? { ipAddressHeaders: ["x-forwarded-for"], trustedProxies }
      : { ipAddressHeaders: ["x-forwarded-for", "x-real-ip"] },
  },
  emailAndPassword: {
    enabled: true,
    // A reset after a compromise must end the attacker's sessions too.
    revokeSessionsOnPasswordReset: true,
    requireEmailVerification: mailerReady,
    ...(mailerReady && {
      // A sign-up with an address that already has an account answers like a new sign-up, so
      // the answer reveals nothing; the owner gets this mail instead. Anyone can trigger it
      // for any address, hence at most one per account and hour.
      onExistingUserSignUp: async ({ user }) => {
        try {
          await enforceRateLimit(`app:existingSignUp:${user.id}`, 1, 60 * 60_000);
        } catch (err) {
          if (err instanceof RateLimitError) return;
          throw err;
        }
        await trySendMail(
          "existing account",
          user.email,
          "You already have an account - Alphorn",
          existingAccountEmailTemplate(requireBaseUrl()),
        );
      },
      sendResetPassword: async ({ user, url }) => {
        await trySendMail(
          "password reset",
          user.email,
          "Reset your password - Alphorn",
          passwordResetEmailTemplate(url),
        );
      },
    }),
  },
  emailVerification: mailerReady
    ? {
        sendOnSignUp: true,
        sendOnSignIn: false,
        autoSignInAfterVerification: true,
        sendVerificationEmail: async ({ user, url }) => {
          await trySendMail(
            "verification",
            user.email,
            "Verify your email - Alphorn",
            verificationEmailTemplate(url),
          );
        },
      }
    : undefined,
  session: {
    additionalFields: {
      // When this session proved a passkey / authenticator app (./second-factor.ts). Server-set only.
      secondFactorAt: { type: "date", required: false, input: false },
      // When this session was created by an SSO sign-in (two-factor-policy.ts). Server-set only.
      ssoSignInAt: { type: "date", required: false, input: false },
      // Provider of that SSO sign-in; only the OIDC IdP counts for project 2FA. Server-set only.
      ssoProviderId: { type: "string", required: false, input: false },
    },
  },
  user: {
    changeEmail: mailerReady ? { enabled: true } : undefined,
    additionalFields: {
      // Locked by an instance admin (src/lib/admin/mutations.ts). Server-set only.
      disabledAt: { type: "date", required: false, input: false },
    },
  },
  // HTTP only (auth.api calls still work): email changes go through requestEmailChange() in
  // profile/actions.ts, which checks the current password first; leaving a project through
  // leaveProject() there, which cannot leave it without an owner.
  disabledPaths: ["/change-email", "/organization/leave"],
  account: {
    accountLinking: {
      enabled: true,
      // No trustedProviders: those link to an existing account by email even when the provider
      // marks the email unverified. Accounts that are already linked sign in either way.
    },
  },
  // OAuth callback failures land on the sign-in page (?error=CODE) instead of Better Auth's error page.
  onAPIError: { errorURL: "/sign-in" },
  socialProviders: {
    ...(process.env.GITHUB_CLIENT_ID && {
      github: {
        clientId: process.env.GITHUB_CLIENT_ID,
        clientSecret: process.env.GITHUB_CLIENT_SECRET!,
      },
    }),
    ...(process.env.GOOGLE_CLIENT_ID && {
      google: {
        clientId: process.env.GOOGLE_CLIENT_ID,
        clientSecret: process.env.GOOGLE_CLIENT_SECRET!,
      },
    }),
    ...(process.env.MICROSOFT_CLIENT_ID && {
      microsoft: {
        clientId: process.env.MICROSOFT_CLIENT_ID,
        clientSecret: process.env.MICROSOFT_CLIENT_SECRET!,
        tenantId: process.env.MICROSOFT_TENANT_ID || "common",
        // Sign-up and linking to an existing account by email need an email Microsoft vouches
        // for. Without one: no user, no link, no session (see accountLinking and the user
        // create hook); the callback redirects to /sign-in with an error instead.
        mapProfileToUser: (profile) => {
          const emailVerified = microsoftEmailVerified(profile);
          // The reason sign-up or linking gets refused: "absent" = the app registration does
          // not send the claim, false = the email's domain is not verified in the user's tenant.
          if (!emailVerified) {
            logger.info(
              { component: "auth", xms_edov: String(profile.xms_edov ?? "absent").slice(0, 16) },
              "Microsoft does not vouch for this account's email",
            );
          }
          return { emailVerified };
        },
        requireEmailVerification: true,
      },
    }),
  },
  rateLimit: {
    enabled: true,
    storage: "database",
    customRules: {
      // Limits no endpoint: request paths start with "/", so this key never matches. Its window
      // only keeps Better Auth's cleanup from deleting the counters of enforceRateLimit().
      "keep-app-counters": { window: LONGEST_RATE_LIMIT_WINDOW_MS / 1000, max: 100 },
    },
  },
  databaseHooks: {
    account: {
      // Alphorn needs no provider tokens after the sign-in (see provider-tokens.ts), so they are not stored. The update
      // hook also clears those an older version stored, on the next sign-in.
      create: { before: async () => ({ data: NO_PROVIDER_TOKENS }) },
      update: { before: async () => ({ data: NO_PROVIDER_TOKENS }) },
    },
    session: {
      create: {
        // Signing in with a passkey proves the second factor on its own; an SSO sign-in counts
        // as a recent sign-in, and through the OIDC IdP also for project 2FA requirements
        // (two-factor-policy.ts). Bound to this session, not the user.
        before: async (session, ctx) => {
          // Pulseward block list, for every sign-in method (./security-hooks.ts).
          await assertSignInAllowed(session.userId, ctx);
          if (ctx?.path === PASSKEY_SIGN_IN_PATH) {
            return { data: { ...session, secondFactorAt: new Date() } };
          }
          if (ctx?.path && SSO_SIGN_IN_PATHS.includes(ctx.path)) {
            // /callback/:id carries the provider in the path, /sign-in/social in the body.
            const provider = (ctx.params?.id ?? ctx.body?.provider) as string | undefined;
            return {
              data: { ...session, ssoSignInAt: new Date(), ssoProviderId: provider ?? null },
            };
          }
        },
        after: async (session, ctx) => reportSignIn(session.userId, ctx),
      },
    },
    user: {
      create: {
        // Every account-creating path (email sign-up, social, OIDC) lands here.
        before: async (user, ctx) => {
          if (!(await canCreateUser(user.email))) {
            throw new APIError("FORBIDDEN", {
              code: "SIGNUP_DISABLED",
              message: "Sign-ups are disabled. Ask an administrator for an invitation.",
            });
          }
          // An account created with a password is verified by a click of the address's owner,
          // whoever set the password. A listed address is created by a provider that vouches
          // for it, or listed only once its account exists.
          if (!user.emailVerified && instanceAdminEmails().has(user.email.toLowerCase())) {
            throw new APIError("FORBIDDEN", {
              code: "INSTANCE_ADMIN_ADDRESS",
              message: "This address is reserved for an instance admin. Sign in with a provider, or ask the operator.",
            });
          }
          // requireEmailVerification only withholds the session: the user and the Microsoft
          // link would still be created, and start working once the address's real owner
          // verifies it. A Microsoft tenant can assert any email, so create nothing.
          const provider =
            ctx?.path && SSO_SIGN_IN_PATHS.includes(ctx.path)
              ? (ctx.params?.id ?? ctx.body?.provider)
              : undefined;
          if (provider === "microsoft" && !user.emailVerified) {
            throw new APIError("FORBIDDEN", {
              code: "email_not_verified",
              message: "Your Microsoft account's email address is not verified.",
            });
          }
        },
        after: async (user, ctx) => reportSignUp(user, ctx),
      },
    },
  },
  hooks: {
    before: createAuthMiddleware(async (ctx) => {
      // Pulseward block lists and detection rules (./security-hooks.ts); inert without a key.
      await securityBefore(ctx);

      // Pending sessions, passkey names, wrong-code limit (./second-factor-hooks.ts).
      await secondFactorBefore(ctx);

      if (ctx.path === "/sign-in/email") {
        const email = ctx.body?.email;
        if (typeof email === "string") {
          // The same client IP as the other rate limits (TRUSTED_PROXIES, see .env.example).
          const ip = clientIp(ctx.headers?.get("x-forwarded-for"), ctx.headers?.get("x-real-ip"));
          await throttleSignIn(email, ip);
        }
        return;
      }

      if (ctx.path === "/sign-up/email") {
        assertUserName(ctx.body?.name);
        const email = ctx.body?.email as string | undefined;
        const password = ctx.body?.password as string | undefined;
        if (email && password) assertStrongPassword(email, password);
        return;
      }

      if (ctx.path === "/update-user") {
        assertUserName(ctx.body?.name);
        return;
      }

      if (ctx.path === "/change-password") {
        const newPassword = ctx.body?.newPassword as string | undefined;
        const email = ctx.context.session?.user?.email as string | undefined;
        if (email && newPassword) assertStrongPassword(email, newPassword);
        return;
      }

      if (ctx.path === "/verify-email") return assertEmailChangeSession(ctx);

      if (ctx.path === "/reset-password") {
        const newPassword = ctx.body?.newPassword as string | undefined;
        const token = (ctx.body?.token ?? ctx.query?.token) as string | undefined;
        if (!newPassword || !token) return;
        const verification = await ctx.context.internalAdapter.findVerificationValue(
          `reset-password:${token}`,
        );
        if (!verification) return;
        const user = await ctx.context.internalAdapter.findUserById(verification.value);
        if (user?.email) assertStrongPassword(user.email, newPassword);
        return;
      }

      if (ctx.path.startsWith("/organization/") && !ORG_PATHS_WITHOUT_2FA.has(ctx.path)) {
        await assertOrg2FA(ctx);
      }
      if (ctx.path === "/organization/create") {
        await assertFreeProjectLimit(ctx);
      }
      if (ORG_ADMIN_READ_PATHS.has(ctx.path)) {
        await assertOrgAdmin(ctx);
      }
      if (ctx.path === "/organization/update-member-role" || ctx.path === "/organization/invite-member") {
        assertSingleRole(ctx.body?.role);
      }
      if (ctx.path === "/organization/update-member-role" && ctx.body?.role === "owner") {
        await assertNewOwnerLimit(ctx);
      }
      if (ctx.path === "/organization/invite-member") await limitInvitations(ctx);
      if (ctx.path === "/organization/create") assertProjectName(ctx.body?.name);
      if (ctx.path === "/organization/update") assertProjectName(ctx.body?.data?.name);
      if (ctx.path === "/organization/accept-invitation") await assertInviterActive(ctx);
    }),
    // Marks a session verified, resets the wrong-code count, signs out other sessions when a
    // factor is removed (./second-factor-hooks.ts).
    after: createAuthMiddleware(async (ctx) => {
      await secondFactorAfter(ctx);
      await securityAfter(ctx);
    }),
  },
  plugins: [
    organization({
      // Deletion goes through deleteProject() only, which refuses while a paid
      // Paddle subscription is still live.
      disableOrganizationDeletion: true,
      organizationHooks: {
        afterCreateOrganization: async ({ organization: org, user }) => {
          if (await undoExcessProject(user.id, org.id)) throw freeProjectLimitReached();
        },
        // Better Auth does not look; the unique key would answer 500.
        beforeAcceptInvitation: async ({ user, organization: org }) => {
          const member = await prisma.member.findFirst({
            where: { organizationId: org.id, userId: user.id },
            select: { id: true },
          });
          if (member) throw new APIError("BAD_REQUEST", { message: "You are already a member of this project" });
        },
      },
      ...(mailerReady && {
        sendInvitationEmail: async ({ id, email, organization: org, inviter }) => {
          const acceptUrl = `${requireBaseUrl()}/accept-invitation/${id}`;
          await trySendMail(
            "invitation",
            email,
            `You've been invited to ${truncate(org.name, 100)} - Alphorn`,
            invitationEmailTemplate(
              org.name,
              // Names from before the limit, or from a sign-in provider, can be longer.
              truncate(inviter.user.name || inviter.user.email, 100),
              acceptUrl,
            ),
          );
        },
      }),
    }),
    twoFactor({
      issuer: "Alphorn",
      // SSO-only users can set up an authenticator app too; users with a password still
      // confirm it.
      allowPasswordless: true,
    }),
    // rpID and origin default to BETTER_AUTH_URL's host/origin.
    passkey({
      rpName: "Alphorn",
      authenticatorSelection: {
        // A passkey sign-in counts as 2FA, so the authenticator must verify the
        // user (biometric or PIN), not just presence. Enforced at registration
        // and at every sign-in.
        userVerification: "required",
        // Discoverable credentials, so "Sign in with passkey" needs no email.
        residentKey: "required",
      },
    }),
    ...(process.env.OIDC_CLIENT_ID
      ? [
          genericOAuth({
            config: [
              {
                providerId: oidcProviderId()!,
                clientId: process.env.OIDC_CLIENT_ID,
                clientSecret: process.env.OIDC_CLIENT_SECRET!,
                discoveryUrl: process.env.OIDC_DISCOVERY_URL,
                authorizationUrl: process.env.OIDC_AUTHORIZATION_URL,
                tokenUrl: process.env.OIDC_TOKEN_URL,
                userInfoUrl: process.env.OIDC_USERINFO_URL,
                scopes: (process.env.OIDC_SCOPES || "openid profile email")
                  .split(" ")
                  .map((s) => s.trim()),
                pkce: process.env.OIDC_PKCE === "true",
              },
            ],
          }),
        ]
      : []),
  ],
});
