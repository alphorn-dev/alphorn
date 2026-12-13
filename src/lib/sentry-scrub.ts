import type { ExhaustiveDataCollection } from "@sentry/node";

// Nothing secret may leave the process through Sentry or OpenTelemetry:
// - Outbound channel URLs carry credentials in their path or query (Telegram
//   bot tokens, Slack/Discord/Teams webhook paths, ntfy/Gotify/Matrix tokens):
//   only their origin is kept.
// - Our own URLs carry tokens in the query (/reset-password?token=, OAuth
//   callbacks) and in a few paths (SECRET_SEGMENT): the query is dropped and
//   those segments are redacted.
// - Request headers, cookies and bodies (API keys, session cookies, webhook
//   payloads, sign-in passwords) and client IPs are not collected
//   (dataCollection) and are dropped again from Sentry events and spans.

const FULL_URL_KEYS = ["url", "http.url", "url.full"];
const PARTIAL_URL_KEYS = ["http.target", "url.path", "url.query"];

// Routes whose next path segment is a secret: Better Auth's reset link, invite links, invitations.
const SECRET_SEGMENT = /(\/api\/auth\/reset-password|\/invite|\/accept-invitation)\/[^/?#\s]+/g;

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

/** A path, URL or span name of our own routes without query/fragment and with secret segments redacted. */
export function scrubPath(value: unknown): string {
  return String(value).replace(/[?#]\S*/g, "").replace(SECRET_SEGMENT, "$1/[Filtered]");
}

// Bodies and client addresses Sentry puts on spans (before beforeSendSpan runs).
const SPAN_PII_KEYS = [
  "http.request.body.data",
  "http.response.body.data",
  "user.ip_address",
  "client.address",
  "network.peer.address",
];

const urlsToOrigin = (v: unknown) => String(v).replace(/https?:\/\/\S+/g, (u) => String(urlOrigin(u)));

function scrubData(data: Record<string, unknown> | undefined): void {
  if (!data) return;
  for (const key of FULL_URL_KEYS) if (key in data) data[key] = urlOrigin(data[key]);
  for (const key of PARTIAL_URL_KEYS) delete data[key];
}

type Crumb = { category?: string; data?: Record<string, unknown> };

export function scrubBreadcrumb<T extends Crumb>(crumb: T): T {
  if (crumb.category === "http" || crumb.category === "fetch" || crumb.category === "xhr") scrubData(crumb.data);
  if (crumb.category === "navigation" && crumb.data) {
    for (const key of ["from", "to"]) if (key in crumb.data) crumb.data[key] = scrubPath(crumb.data[key]);
  }
  return crumb;
}

// Sentry v11 streamed span shape. Outgoing requests keep only the origin;
// inbound spans keep their path, minus query and secret segments. `url.full` is
// client-only in OTel semconv, so it marks a span as outgoing even without the op.
export function scrubSpan<T extends { name: string; attributes: Record<string, unknown> }>(
  span: T,
): T {
  const attrs = span.attributes;
  for (const key of Object.keys(attrs)) {
    if (SPAN_PII_KEYS.includes(key) || key.startsWith("http.request.header.") || key.startsWith("http.response.header.")) {
      delete attrs[key];
    }
  }
  const op = attrs["sentry.op"];
  if ((typeof op === "string" && op.startsWith("http.client")) || "url.full" in attrs) {
    scrubData(attrs);
    span.name = urlsToOrigin(span.name);
    return span;
  }
  for (const key of [...FULL_URL_KEYS, "http.target", "url.path"]) if (key in attrs) attrs[key] = scrubPath(attrs[key]);
  delete attrs["url.query"];
  span.name = scrubPath(urlsToOrigin(span.name));
  return span;
}

interface ScrubbableEvent {
  transaction?: string;
  request?: { url?: string; query_string?: unknown; headers?: unknown; cookies?: unknown; data?: unknown };
  breadcrumbs?: Crumb[];
  user?: { ip_address?: unknown };
  contexts?: { [key: string]: unknown };
}

/** beforeSend / beforeSendTransaction: no headers, cookies, body, query or client IP; secret path segments redacted. */
export function scrubEvent<T extends ScrubbableEvent>(event: T): T {
  if (event.transaction) event.transaction = scrubPath(event.transaction);
  // Set by onRequestError (captureRequestError): path plus query.
  const nextjs = event.contexts?.nextjs as { request_path?: unknown } | undefined;
  if (nextjs?.request_path) nextjs.request_path = scrubPath(nextjs.request_path);
  // The user id (Sentry.setUser) stays.
  if (event.user) delete event.user.ip_address;
  const req = event.request;
  if (req) {
    if (req.url) req.url = scrubPath(req.url);
    delete req.query_string;
    delete req.headers;
    delete req.cookies;
    delete req.data;
  }
  event.breadcrumbs?.forEach(scrubBreadcrumb);
  return event;
}

// Sentry 11 collects all of these by default (sendDefaultPii is gone). Exhaustive,
// so an SDK update that adds a category fails typecheck until it is decided here.
const dataCollection = {
  userInfo: false,
  cookies: false,
  httpHeaders: { request: false, response: false },
  httpBodies: [],
  urlQueryParams: false,
  graphQL: { document: false, variables: false },
  genAI: { inputs: false, outputs: false },
  mcp: { inputs: false, outputs: false },
  databaseQueryData: false,
  queues: false,
  stackFrameVariables: false,
  frameContextLines: 5,
} satisfies ExhaustiveDataCollection;

/** Spread into every Sentry.init (server, browser, worker, SSE server). */
export const sentryScrubOptions = {
  dataCollection,
  // No sentry-trace/baggage on outgoing requests: they go to user-supplied channel
  // URLs, and there is no downstream service of our own to propagate to.
  tracePropagationTargets: [],
  beforeBreadcrumb: scrubBreadcrumb,
  beforeSendSpan: scrubSpan,
  beforeSend: scrubEvent,
  beforeSendTransaction: scrubEvent,
};

// Same rules for OpenTelemetry spans (src/otel.ts), applied in a SpanProcessor's
// onEnding. Outgoing (CLIENT) spans keep only the origin. Inbound spans keep
// their path minus query and secret segments.
const SPAN_KIND_CLIENT = 2;

interface WritableOtelSpan {
  kind: number;
  name: string;
  attributes: Record<string, unknown>;
  setAttribute(key: string, value: string): unknown;
  updateName(name: string): unknown;
}

export function scrubOtelSpan(span: WritableOtelSpan): void {
  const attrs = span.attributes;
  const set = (key: string, fn: (v: unknown) => unknown) => {
    if (key in attrs) span.setAttribute(key, String(fn(attrs[key])));
  };
  // Next.js names its fetch spans "fetch POST <full url>" (also in next.span_name), on any span kind.
  const name = (v: unknown) => scrubPath(urlsToOrigin(v));
  span.updateName(name(span.name));
  set("next.span_name", name);
  if (span.kind === SPAN_KIND_CLIENT) {
    for (const key of FULL_URL_KEYS) set(key, urlOrigin);
    for (const key of PARTIAL_URL_KEYS) set(key, () => "[Filtered]");
    return;
  }
  for (const key of [...FULL_URL_KEYS, "http.target", "url.path"]) set(key, scrubPath);
  set("url.query", () => "[Filtered]");
}
