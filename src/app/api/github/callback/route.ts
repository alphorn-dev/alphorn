import { timingSafeEqual } from "crypto";
import { nanoid } from "nanoid";
import { NextResponse, type NextRequest } from "next/server";
import { unstable_rethrow } from "next/navigation";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { requireAdminOrOwner } from "@/lib/auth/server";
import {
  apiKeyPrefix,
  generateApiKey,
  generatePublicId,
  generateWebhookId,
  hashApiKey,
} from "@/lib/api-key";
import {
  DEFAULT_GITHUB_EVENTS,
  exchangeCode,
  githubAppConfig,
  checkInstallationAuthority,
  installUrl,
  listAdministeredInstallations,
} from "@/lib/github/app";
import { baseUrl, CALLBACK_PATH, CONNECT_COOKIE as COOKIE, type ConnectState } from "@/lib/github/connect";
import { recordAudit } from "@/lib/audit";
import { requestContextFrom } from "@/lib/security";
import { logger as rootLogger } from "@/lib/logger";
import { withinWebhookLimit } from "@/lib/webhook-limit";
import { UserError } from "@/lib/action-result";

const logger = rootLogger.child({ component: "github-connect" });
function redirectTo(path: string): NextResponse {
  const res = NextResponse.redirect(new URL(path, baseUrl()));
  res.cookies.delete({ name: COOKIE, path: CALLBACK_PATH });
  return res;
}

const fail = (code: string) => redirectTo(`/webhooks?github_error=${code}`);

function readState(req: NextRequest): ConnectState | null {
  const raw = req.cookies.get(COOKIE)?.value;
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<ConnectState>;
    if (
      typeof parsed.nonce === "string" &&
      (typeof parsed.installationId === "string" || parsed.installationId === null) &&
      typeof parsed.orgId === "string"
    ) {
      return parsed as ConnectState;
    }
  } catch {
    // fall through
  }
  return null;
}

function sameString(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * Connect flow; set this URL as the App's Setup URL and Callback URL:
 *
 * 1. Either `?start=1` (the Connect button) or `installation_id` (GitHub after
 *    an installation). A GET can come from any site, so it only leads to the
 *    confirmation on /webhooks/github. Its button (a POST, see beginConnect)
 *    remembers the spoofable id in a cookie bound to the project and a nonce
 *    and sends the user through OAuth.
 * 2. OAuth returns `code` + `state`. We check the nonce and exchange the code.
 *    With an installation id we ask GitHub whether this user owns it (see
 *    checkInstallationAuthority) and only then link it. Without one (start),
 *    we send the user to the picker with the installations they may connect,
 *    or straight to installing the App if there are none. Picking one runs
 *    step 1 again with its installation_id, so the check above always runs.
 */
export async function GET(req: NextRequest) {
  const config = githubAppConfig();
  if (!config) return NextResponse.json({ error: "Not found" }, { status: 404 });

  let admin: Awaited<ReturnType<typeof requireAdminOrOwner>>;
  try {
    admin = await requireAdminOrOwner();
  } catch (err) {
    unstable_rethrow(err);
    // UserError: not an admin, no project or 2FA owed. Anything else is a real failure.
    if (!(err instanceof UserError)) {
      logger.error({ err }, "GitHub connect admin check failed");
    }
    return fail("permission");
  }

  const { orgId } = admin;
  const params = req.nextUrl.searchParams;
  const code = params.get("code");
  const stateParam = params.get("state");

  if (code && stateParam) {
    const state = readState(req);
    if (!state || !sameString(state.nonce, stateParam) || state.orgId !== orgId) {
      logger.info({ orgId }, "GitHub connect state mismatch");
      return fail("state");
    }
    const token = await exchangeCode(config, code);
    if (!token) return fail("oauth");

    if (state.installationId === null) {
      const installations = await listAdministeredInstallations(token);
      if (installations.length === 0) return redirectTo(installUrl(config));
      // Ids and logins are only for display: picking one re-runs the verified flow.
      const picker = new URLSearchParams(installations.map((i) => ["i", `${i.id}:${i.login}`]));
      return redirectTo(`/webhooks/github?${picker}`);
    }

    const installationId = BigInt(state.installationId);
    const owner = await checkInstallationAuthority(token, installationId);
    if (!owner.ok) {
      logger.info(
        { orgId, installationId: state.installationId, reason: owner.reason },
        "GitHub connect rejected: user lacks authority over installation",
      );
      return fail(owner.reason);
    }

    const webhookId = generateWebhookId();
    const unusedKey = generateApiKey();
    try {
      await withinWebhookLimit(orgId, async (tx) => {
        await tx.webhook.create({
          data: {
            id: webhookId,
            name: `GitHub (${owner.login})`,
            // Events come in through /api/github/webhook. The /n/ endpoint
            // stays locked behind a key nobody knows, so it can't be used to
            // inject fake GitHub events into this webhook.
            apiKeyHash: hashApiKey(unusedKey),
            apiKeyPrefix: apiKeyPrefix(unusedKey),
            publicId: generatePublicId(),
            requireAuth: true,
            extractMode: "auto",
            organizationId: orgId,
          },
        });
        await tx.githubInstallation.create({
          data: {
            id: `ghi_${nanoid(16)}`,
            installationId,
            events: DEFAULT_GITHUB_EVENTS,
            webhookId,
            organizationId: orgId,
          },
        });
      });
    } catch (err) {
      // The plan's webhook limit (UserError from withinWebhookLimit).
      if (err instanceof UserError) return fail("limit");
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
        // Already linked to this project (connected twice, e.g. in two tabs).
        const existing = await prisma.githubInstallation.findUniqueOrThrow({
          where: { installationId_organizationId: { installationId, organizationId: orgId } },
        });
        return redirectTo(`/webhooks/${existing.webhookId}`);
      }
      // A database or billing failure: not a limit, so not shown as one (reported by onRequestError).
      throw err;
    }

    await recordAudit({
      orgId,
      actor: { type: "user", userId: admin.session.user.id },
      action: "github.connect",
      target: { type: "webhook", id: webhookId, name: `GitHub (${owner.login})` },
      context: requestContextFrom(req.headers),
    });
    logger.info({ orgId, webhookId, installationId: state.installationId }, "GitHub App connected");
    return redirectTo(`/webhooks/${webhookId}?github=connected`);
  }

  const installationParam = params.get("installation_id");
  if (installationParam !== null) {
    if (!/^\d{1,19}$/.test(installationParam)) return fail("install");
    // Already linked to this project (e.g. "Redirect on update" after changing repos).
    const existing = await prisma.githubInstallation.findUnique({
      where: {
        installationId_organizationId: { installationId: BigInt(installationParam), organizationId: orgId },
      },
      select: { webhookId: true },
    });
    if (existing) return redirectTo(`/webhooks/${existing.webhookId}`);
    return redirectTo(`/webhooks/github?installation_id=${installationParam}`);
  }
  if (params.get("start") === "1") return redirectTo("/webhooks/github");
  return fail("install");
}
