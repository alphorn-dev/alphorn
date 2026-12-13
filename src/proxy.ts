import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { securityProxy } from "@pulseward/security/next";
import { security } from "@/lib/security";
import { auth } from "@/lib/auth";
import { signOutUser } from "@/lib/auth/security-hooks";

// Pulseward block lists and the hammering rule on API routes and pages (inert without a key); a
// blocked account or "Require new sign-in" in Pulseward signs the user out (signOutUser). Not on:
// health checks (monitors), session keeping (useSession polls get-session; blocking it signs
// out everyone behind a shared IP), SSE streams (long-lived, reconnect often), and Better Auth's
// reset link (the token is in the path and would reach Pulseward as the route; Better Auth
// rate-limits it). Webhooks never reach the proxy (see the matcher). Scanner paths (/.env,
// /.git/, ...) are reported on every path the matcher below lets through.
const UNGUARDED_API = [
  "/api/health",
  "/api/sentry-config",
  "/api/auth/get-session",
  "/api/auth/sign-out",
  "/api/auth/reset-password/",
  "/api/stream/",
];
const guardApp = securityProxy(security, {
  // Pages too, so a blocked user browsing is signed out; never public pages (invite/reset links
  // whose token is in the path and would reach Pulseward as the route).
  match: (p) => (p.startsWith("/api/") ? !UNGUARDED_API.some((u) => p.startsWith(u)) : !publicPaths.some((u) => p.startsWith(u))),
  user: signedInUser,
  signOut: (request, user) => signOutUser(request as NextRequest, user),
});

/**
 * The signed-in user for the guard, so Pulseward's account actions reach live sessions. Better
 * Auth itself resolves the session (cookie name, signature, expiry), and only while the policy
 * names an account at all: otherwise no lookup.
 */
async function signedInUser(request: Request) {
  const p = security.policy;
  if (!p.blocklist.some((e) => e.kind === "account") && !p.stepUp.length) return null;
  const s = await auth.api.getSession({ headers: request.headers, query: { disableRefresh: true } });
  return s && { userId: s.user.id, email: s.user.email, sessionCreatedAt: s.session.createdAt };
}

const publicPaths = [
  "/sign-in",
  "/sign-up",
  "/verify-2fa",
  "/verify-email",
  "/forgot-password",
  "/reset-password",
  "/invite",
  "/accept-invitation",
  "/api/auth",
  "/api/stream/",
  "/api/health",
  "/api/sentry-config",
];

/**
 * Per-request CSP. 'strict-dynamic' + nonce: only scripts Next renders with
 * this nonce run, plus scripts those load (Paddle.js). Next reads the nonce
 * from the request's CSP header and attaches it during SSR, which is why the
 * root layout forces dynamic rendering. React needs eval in dev only.
 */
function contentSecurityPolicy(nonce: string): string {
  const devEval = process.env.NODE_ENV === "development" ? " 'unsafe-eval'" : "";
  return [
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${devEval}`,
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
}

export async function proxy(request: NextRequest) {
  const denied = await guardApp(request);
  if (denied) return denied;

  const { pathname } = request.nextUrl;

  if (!publicPaths.some((p) => pathname.startsWith(p))) {
    // Check for Better Auth session cookie
    const sessionToken =
      request.cookies.get("better-auth.session_token") ??
      request.cookies.get("__Secure-better-auth.session_token");

    if (!sessionToken) {
      const signInUrl = new URL("/sign-in", request.url);
      // With the query string (filters, callback params); sign-in passes it through sanitizeRedirect.
      signInUrl.searchParams.set("redirect", pathname + request.nextUrl.search);
      return NextResponse.redirect(signInUrl);
    }
  }

  const nonce = btoa(crypto.randomUUID());
  const csp = contentSecurityPolicy(nonce);

  // Forward pathname and nonce as request headers so Server Components can read them
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-pathname", pathname);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", csp);

  const response = NextResponse.next({
    request: { headers: requestHeaders },
  });
  response.headers.set("x-pathname", pathname);
  response.headers.set("Content-Security-Policy", csp);
  return response;
}

// Webhook receivers (/n/, Paddle, GitHub) are left out: they are public and outside the guard
// (/n/ runs its own Pulseward check), and the proxy would buffer their bodies (up to
// proxyClientMaxBodySize) before the receivers' own size limits apply, and add the request
// headers above to stored messages.
export const config = {
  matcher: [
    "/((?!n/[^/]+/?$|api/paddle/webhook/?$|api/github/webhook/?$|_next/static|_next/image|favicon.ico|icon.png|apple-icon.png|logo.svg|og-image.png|sitemap.xml|robots.txt|openapi.json).*)",
  ],
};
