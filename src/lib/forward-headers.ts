import { TRACE_HEADER } from "@/lib/webhook-loop/hops";

// Headers describing the hop to Alphorn rather than the event: the HTTP client
// recomputes them, or they would leak proxy/client details to the target.
const HOP_HEADERS = new Set([
  "host",
  "content-length",
  "connection",
  "keep-alive",
  "transfer-encoding",
  "te",
  "trailer",
  "upgrade",
  "expect",
  "accept-encoding",
  "forwarded",
  "via",
  "x-real-ip",
  "true-client-ip",
  "x-http-method-override",
  "cookie",
  "set-cookie",
  TRACE_HEADER,
  // Set by src/proxy.ts on the request: x-pathname is /n/<publicId>, the
  // webhook's ingest credential when it does not require auth.
  "x-pathname",
  "x-nonce",
  "content-security-policy",
]);
const HOP_PREFIXES = ["x-forwarded-", "cf-", "x-amzn-", "x-envoy-", "x-original-"];

// Shared secrets, keys and signatures (X-Gitlab-Token, X-Hub-Signature-256,
// Stripe-Signature, Api-Key, X-Goog-Api-Key, X-Functions-Key, ...).
// Signatures would not verify anyway: the payload is re-serialized from jsonb.
// X-Event-Key (Bitbucket's event name) is the one "-key" header kept.
// Also session ids, JWT assertions, CSRF crumbs, identity-provider principals,
// client IPs from other proxies (X-Client-IP, Fly-Client-IP), and the
// X-Auth*/X-Api* families.
const SECRET_PATTERN =
  /token|secret|signature|password|passphrase|auth|hmac|credential|apikey|jwt|session|crumb|principal|client-ip|(^|-)sig(-|$)|^x-api|(?<!event)-key$|^key$/;

/**
 * Request headers the Forward channel replays to its target and templates see
 * as `$headers`, e.g. X-GitHub-Event or Content-Type. Credentials, signatures
 * and hop/infra headers are dropped. Keys are lowercase.
 */
export function pickForwardHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    const lower = key.toLowerCase();
    if (HOP_HEADERS.has(lower)) continue;
    if (HOP_PREFIXES.some((p) => lower.startsWith(p))) continue;
    if (SECRET_PATTERN.test(lower)) continue;
    out[lower] = value;
  }
  return out;
}
