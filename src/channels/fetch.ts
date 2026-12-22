import { PermanentChannelError, rememberSecrets } from "./errors";

// 15s is long enough for slow-but-alive webhook targets and short enough that
// a hung endpoint doesn't tie up a worker slot until pg-boss' 5min expiry.
const CHANNEL_FETCH_TIMEOUT_MS = 15_000;

// Same limit as fetch itself.
const MAX_REDIRECTS = 20;

/**
 * fetch with a timeout that never loses the body on a redirect. fetch turns a POST into a GET
 * without a body on 301/302 (any method on 303), so a 200 from the new URL would count as
 * delivered although nothing arrived. Redirects that keep method and body are followed, one hop
 * at a time because `redirect: "follow"` doesn't tell which kind of redirect it followed.
 */
export async function fetchWithTimeout(
  url: string | URL,
  init: RequestInit = {},
  timeoutMs: number = CHANNEL_FETCH_TIMEOUT_MS,
): Promise<Response> {
  const signal = init.signal ?? AbortSignal.timeout(timeoutMs);
  if (!init.method || init.method === "GET" || init.method === "HEAD") {
    const res = await request(url, { ...init, signal });
    if (!res.ok) rememberSecrets(res, [url], init.headers);
    return res;
  }

  let current = url;
  let headers = init.headers;
  const urls: (string | URL)[] = [];
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await request(current, { ...init, headers, signal, redirect: "manual" });
    const isRedirect = [301, 302, 303, 307, 308].includes(res.status);
    const dropsBody = res.status === 303 || (init.method === "POST" && (res.status === 301 || res.status === 302));
    const location = res.headers.get("location");
    urls.push(current);
    if (!dropsBody && !(isRedirect && location)) {
      if (!res.ok) rememberSecrets(res, urls, init.headers);
      return res;
    }
    await res.body?.cancel();

    const from = new URL(current);
    // Header values are read as latin1, but servers send UTF-8 (fetch decodes it the same way).
    const next = location ? URL.parse(Buffer.from(location, "latin1").toString("utf8"), from) : null;
    // Only the origin goes into the message: all project members see it, and the path, query or
    // credentials of the redirect can contain a secret.
    const isHttp = next?.protocol === "http:" || next?.protocol === "https:";
    const target = isHttp ? ` to ${next.origin === from.origin ? "another path on " : ""}${next.origin}` : "";
    if (dropsBody) {
      throw redirectError(
        res.status,
        `The target answered with a ${res.status} redirect${target}, which drops the notification. Use the final URL in the channel settings.`,
      );
    }
    // fetch refuses these too, but its error message would contain the full URL.
    if (!next || !isHttp || next.username || next.password) {
      throw redirectError(res.status, `The target answered with a ${res.status} redirect${target} that can't be followed.`);
    }
    if (next.origin !== from.origin) {
      // The same headers fetch drops on a cross-origin redirect.
      const kept = new Headers(headers);
      for (const name of ["authorization", "proxy-authorization", "cookie", "host"]) kept.delete(name);
      headers = kept;
    }
    current = next;
  }
  throw new PermanentChannelError("The target redirected too many times.");
}

/**
 * fetch without its messages about an unusable URL or header: they contain the full value, so a
 * password in the URL or a token with a pasted line break. A retry can't fix either.
 */
async function request(url: string | URL, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (err) {
    // "fetch failed" is every network error, with the reason only in `cause`.
    if (!(err instanceof TypeError) || err.message === "fetch failed") throw err;
    throw new PermanentChannelError(
      "The request could not be built. Check the channel settings: the URL must be valid and without user:password@, and tokens and headers must not contain line breaks or special characters.",
    );
  }
}

function redirectError(status: number, message: string): PermanentChannelError {
  return Object.assign(new PermanentChannelError(message), { status });
}
