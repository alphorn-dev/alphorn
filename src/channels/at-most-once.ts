import { fetchWithTimeout } from "./fetch";
import { PermanentChannelError, throwIfNotOk } from "./errors";

const NOT_RETRIED = "Not retried to avoid a duplicate.";

/**
 * POST for channels that start work that can't be undone (an agent run, an issue).
 * At-most-once: a timeout, network error or 5xx may hide a request that already succeeded
 * at the vendor, so every failure is permanent. Channels using this also set `atMostOnce`
 * on their handler, which makes the worker treat the delivery as terminal once it is sent;
 * that is why a 429 (a plain rejection) is not retried either.
 */
export async function postAtMostOnce(url: string, init: RequestInit, label: string): Promise<void> {
  let res: Response;
  try {
    res = await fetchWithTimeout(url, { ...init, method: "POST" });
  } catch (err) {
    // A redirect that would lose the body: the message is written by us and safe to show.
    if (err instanceof PermanentChannelError) throw err;
    // The name only: undici puts an invalid header value (the token) into the message.
    const reason = err instanceof Error ? err.name : "unknown error";
    throw new PermanentChannelError(`${label} request failed (${reason}). ${NOT_RETRIED}`);
  }
  if (res.status === 429 || res.status >= 500) {
    const body = (await res.text().catch(() => "")).slice(0, 500);
    const note = res.status === 429 ? "Rate limited, not sent. Resend it later." : NOT_RETRIED;
    throw Object.assign(new PermanentChannelError(`${label} error ${res.status}: ${body}. ${note}`), {
      status: res.status,
    });
  }
  await throwIfNotOk(res, label);
}
