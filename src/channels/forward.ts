import { z } from "zod";
import { registerChannel } from "./registry";
import { fetchWithTimeout } from "./fetch";
import { throwIfNotOk, PermanentChannelError } from "./errors";
import { SAME_HOST_ERROR, isSameHostAsApp, refineNotAppHost } from "./utils";
import { TRACE_HEADER, traceHeaders } from "@/lib/webhook-loop/hops";
import { meta } from "./forward.meta";

// Same validation as the Webhook channel: undici rejects invalid header names
// and values with CR/LF, so fail at save time instead of retrying.
const configSchema = z.object({
  url: refineNotAppHost(z.string().url("Must be a valid URL")),
  method: z.enum(["POST", "PUT"]).default("POST"),
  headers: z
    .record(
      z
        .string()
        .regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/, "Invalid header name")
        // Header names are case-insensitive: "X-Alphorn-Trace" would be sent
        // next to the real trace header and break loop detection.
        .refine((name) => name.toLowerCase() !== TRACE_HEADER, "This header is set by Alphorn"),
      z.string().regex(/^[\t\x20-\x7e\x80-\xff]*$/, "Invalid header value"),
    )
    .default({}),
});

registerChannel({
  ...meta,
  configSchema,
  async send(config, notification, context) {
    const { url, method, headers } = config;
    if (isSameHostAsApp(url)) {
      throw new PermanentChannelError(SAME_HOST_ERROR);
    }

    // non-JSON bodies are not stored raw, so they are relayed as the
    // stored message text (capped at 4000 chars). Store the raw body if a
    // text relay ever needs to be byte-exact.
    const body = notification.payload
      ? JSON.stringify(notification.payload)
      : notification.message;
    const original = notification.headers ?? {};
    // Case-insensitive merge: configured headers replace forwarded ones.
    const merged = new Map<string, [string, string]>();
    const put = (k: string, v: string) => merged.set(k.toLowerCase(), [k, v]);
    for (const [k, v] of Object.entries(original)) put(k, v);
    if (!merged.has("content-type")) {
      put("content-type", notification.payload ? "application/json" : "text/plain; charset=utf-8");
    }
    for (const [k, v] of Object.entries(headers)) put(k, v);
    for (const [k, v] of Object.entries(traceHeaders(context.trace))) put(k, v);

    const res = await fetchWithTimeout(url, {
      method,
      // Trace header is put last, so neither the original request nor custom headers can drop it.
      headers: Object.fromEntries(merged.values()),
      body,
    });
    await throwIfNotOk(res, "Forward");
  },
  async test(config) {
    const { url, method, headers } = config;
    if (isSameHostAsApp(url)) {
      throw new PermanentChannelError(SAME_HOST_ERROR);
    }
    const res = await fetchWithTimeout(url, {
      method,
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({
        message: "This is a test request from Alphorn. Real requests carry the original webhook body.",
        _test: true,
      }),
    });
    await throwIfNotOk(res, "Forward");
  },
});
