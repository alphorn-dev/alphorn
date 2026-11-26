// Outbound channel URLs carry credentials in their path or query (Telegram
// bot tokens, Slack/Discord/Teams webhook paths, ntfy/Gotify/Matrix tokens).
// Sentry records them verbatim on HTTP breadcrumbs and client spans, so keep
// only the origin.

const FULL_URL_KEYS = ["url", "http.url", "url.full"];
const PARTIAL_URL_KEYS = ["http.target", "url.path", "url.query"];

export function urlOrigin(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    const url = new URL(value);
    if (url.protocol === "http:" || url.protocol === "https:") return url.origin;
  } catch {
    // not a URL
  }
  return "[Filtered]";
}

function scrubData(data: Record<string, unknown> | undefined): void {
  if (!data) return;
  for (const key of FULL_URL_KEYS) if (key in data) data[key] = urlOrigin(data[key]);
  for (const key of PARTIAL_URL_KEYS) delete data[key];
}

export function scrubBreadcrumb<T extends { category?: string; data?: Record<string, unknown> }>(
  crumb: T,
): T {
  if (crumb.category === "http" || crumb.category === "fetch") scrubData(crumb.data);
  return crumb;
}

// Sentry v11 streamed span shape. Only outgoing requests are scrubbed
// (`url.full` is client-only in OTel semconv); inbound server spans describe
// our own routes and keep their path.
export function scrubSpan<T extends { name: string; attributes: Record<string, unknown> }>(
  span: T,
): T {
  const attrs = span.attributes;
  if (attrs["sentry.op"] !== "http.client" && !("url.full" in attrs)) return span;
  scrubData(attrs);
  span.name = span.name.replace(/https?:\/\/\S+/g, (u) => String(urlOrigin(u)));
  return span;
}

// Same rule for OpenTelemetry spans (src/otel.ts), applied in a SpanProcessor's
// onEnding. Outgoing (CLIENT) spans keep only the origin. Inbound spans keep
// their path but lose the query string: Next.js records `http.target` with it,
// and page URLs such as /reset-password?token=... carry secrets there.
const SPAN_KIND_CLIENT = 2;

interface WritableOtelSpan {
  kind: number;
  attributes: Record<string, unknown>;
  setAttribute(key: string, value: string): unknown;
}

export function scrubOtelSpan(span: WritableOtelSpan): void {
  const attrs = span.attributes;
  const set = (key: string, fn: (v: unknown) => unknown) => {
    if (key in attrs) span.setAttribute(key, String(fn(attrs[key])));
  };
  if (span.kind === SPAN_KIND_CLIENT) {
    for (const key of FULL_URL_KEYS) set(key, urlOrigin);
    for (const key of PARTIAL_URL_KEYS) set(key, () => "[Filtered]");
    return;
  }
  const stripQuery = (v: unknown) => String(v).split("?")[0];
  for (const key of [...FULL_URL_KEYS, "http.target"]) set(key, stripQuery);
  set("url.query", () => "[Filtered]");
}
