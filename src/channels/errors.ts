export class PermanentChannelError extends Error {
  /** True for operator misconfiguration: no retries, but not the target's fault. */
  readonly internal: boolean;
  constructor(message: string, opts?: { internal?: boolean }) {
    super(message);
    this.internal = opts?.internal ?? false;
    this.name = "PermanentChannelError";
  }
}

export function isPermanentChannelError(
  err: unknown
): err is PermanentChannelError {
  return err instanceof PermanentChannelError;
}

// Request secrets per response, for redaction: see rememberSecrets.
const responseSecrets = new WeakMap<Response, string[]>();

/**
 * Notes what must not be shown if this response turns out to be an error: the paths and queries of
 * the called URLs (webhook URLs carry their token there) and the header values. Many targets echo
 * them ("Cannot POST /hooks/<token>"), and all project members can read a delivery error.
 */
export function rememberSecrets(res: Response, urls: (string | URL)[], headers: HeadersInit | undefined): void {
  const found = urls.flatMap((url) => {
    const { pathname, search } = new URL(url);
    // Only parts that look like an id or a token, so that words of the error text survive.
    const parts = pathname.split("/").filter((p) => p.length >= 16 || (p.length >= 8 && /\d/.test(p)));
    const query = search.slice(1).split("&").map((p) => p.slice(p.indexOf("=") + 1));
    return [pathname + search, pathname, ...parts, ...query];
  });
  for (const [name, value] of new Headers(headers)) {
    if (name === "content-type" || name === "accept") continue;
    const credential = value.slice(value.lastIndexOf(" ") + 1);
    found.push(value, credential);
    if (/^basic /i.test(value)) {
      const pair = Buffer.from(credential, "base64").toString("latin1");
      found.push(pair, pair.slice(pair.indexOf(":") + 1));
    }
  }
  const all = new Set(found.flatMap((s) => [s, decodeOrKeep(s)]).filter((s) => s.length >= 6));
  // Longest first: replacing a part would hide the rest of the longer one.
  responseSecrets.set(res, [...all].sort((a, b) => b.length - a.length));
}

function decodeOrKeep(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** The response text for an error message: without the request's secrets, then capped. */
export async function errorBody(res: Response): Promise<string> {
  let body = await res.text();
  for (const secret of responseSecrets.get(res) ?? []) body = body.replaceAll(secret, "[redacted]");
  return body.slice(0, 500);
}

/**
 * Throws a standardized Error if the response is not ok. 4xx (other than 429)
 * is treated as permanent so pg-boss short-circuits retries on bad auth, bad
 * URLs, and malformed payloads. 5xx stays transient and gets retried. So does 429,
 * with the target's Retry-After as `retryAfterMs`: the worker reschedules it
 * without using up an attempt.
 */
export async function throwIfNotOk(
  res: Response,
  label: string
): Promise<void> {
  if (res.ok) return;
  // Capped: the message lands in Delivery.lastError, the UI, Sentry and
  // failure notifications, and some APIs echo the whole request back.
  const body = await errorBody(res);
  const msg = `${label} error ${res.status}: ${body}`;
  const err =
    res.status !== 429 && res.status >= 400 && res.status < 500
      ? new PermanentChannelError(msg)
      : new Error(msg);
  throw Object.assign(err, {
    status: res.status,
    ...(res.status === 429 && { retryAfterMs: parseRetryAfter(res, body) }),
  });
}

/** Seconds or an HTTP date from the header, else `retry_after` (seconds) from a Telegram or Discord body. */
function parseRetryAfter(res: Response, body: string): number | undefined {
  const value = res.headers.get("retry-after") ?? /"retry_after":\s*([\d.]+)/.exec(body)?.[1];
  if (!value) return undefined;
  const seconds = Number(value);
  const ms = Number.isNaN(seconds) ? Date.parse(value) - Date.now() : seconds * 1000;
  return Number.isNaN(ms) ? undefined : Math.max(0, ms);
}

/**
 * Log fields for a delivery error without its message. Provider responses and SMTP replies
 * can echo recipients or the notification itself, and logs go to Sentry (AGENTS.md: no PII or
 * message bodies in logs). The full text stays in Delivery.lastError, shown to the project.
 */
export function errorLogFields(err: unknown): Record<string, unknown> {
  const e = (err ?? {}) as { name?: unknown; code?: unknown; responseCode?: unknown; status?: unknown };
  return {
    errorName: err instanceof Error ? err.name : typeof err,
    ...(e.status !== undefined && { status: e.status }),
    ...(e.code !== undefined && { code: e.code }),
    ...(e.responseCode !== undefined && { responseCode: e.responseCode }),
  };
}

/**
 * Whether a delivery error came from the target (HTTP status, network/SMTP
 * error code, timeout) rather than from our own code. Those are the project's
 * problem, shown in the UI and the failure notification, and must not become
 * Sentry events: one revoked Slack webhook would otherwise file hundreds.
 */
export function isExternalDeliveryError(err: unknown): boolean {
  if (isPermanentChannelError(err)) return !err.internal;
  if (err instanceof Error && err.name.startsWith("PrismaClient")) return false;
  const e = (err ?? {}) as {
    name?: unknown;
    status?: unknown;
    code?: unknown;
    responseCode?: unknown;
    cause?: { code?: unknown };
  };
  return (
    e.status !== undefined ||
    e.code !== undefined ||
    e.responseCode !== undefined ||
    e.cause?.code !== undefined || // undici "fetch failed" (ECONNREFUSED, ENOTFOUND, ...)
    e.name === "AbortError" ||
    e.name === "TimeoutError"
  );
}
