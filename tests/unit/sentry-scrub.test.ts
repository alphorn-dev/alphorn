import { describe, expect, it } from "vitest";
import { scrubBreadcrumb, scrubEvent, scrubOtelSpan, scrubPath, scrubSpan, sentryScrubOptions } from "@/lib/sentry-scrub";

const TOKEN_URL = "https://api.telegram.org/bot123:SECRET/sendMessage?x=1";

describe("sentry scrub", () => {
  it("reduces http breadcrumb URLs to their origin", () => {
    const crumb = scrubBreadcrumb({ category: "http", data: { url: TOKEN_URL, status_code: 200 } });
    expect(crumb.data).toEqual({ url: "https://api.telegram.org", status_code: 200 });
  });

  it("filters non-http URLs such as CONNECT targets", () => {
    const crumb = scrubBreadcrumb({ category: "http", data: { url: "api.telegram.org://443" } });
    expect(crumb.data?.url).toBe("[Filtered]");
  });

  it("leaves other breadcrumbs alone", () => {
    const crumb = scrubBreadcrumb({ category: "console", data: { url: TOKEN_URL } });
    expect(crumb.data?.url).toBe(TOKEN_URL);
  });

  it("scrubs outgoing span attributes and description", () => {
    const span = scrubSpan({
      name: `POST ${TOKEN_URL}`,
      attributes: {
        "sentry.op": "http.client",
        "url.full": TOKEN_URL,
        "http.url": TOKEN_URL,
        "url.path": "/bot123:SECRET/sendMessage",
        "url.query": "?x=1",
      },
    });
    expect(JSON.stringify(span)).not.toContain("SECRET");
    expect(span.name).toBe("POST https://api.telegram.org");
    expect(span.attributes["url.full"]).toBe("https://api.telegram.org");
  });

  it("treats spans with url.full as outgoing even without the http.client op", () => {
    const span = scrubSpan({ name: `POST ${TOKEN_URL}`, attributes: { "url.full": TOKEN_URL } });
    expect(JSON.stringify(span)).not.toContain("SECRET");
    expect(span.attributes["url.full"]).toBe("https://api.telegram.org");
  });

  it("drops headers, bodies and client addresses from spans", () => {
    const span = scrubSpan({
      name: "POST /api/auth/sign-in/email",
      attributes: {
        "sentry.op": "http.server",
        "http.request.body.data": '{"password":"SECRET"}',
        "http.response.body.data": "SECRET",
        "http.request.header.cookie": "session=SECRET",
        "http.request.header.authorization": "Bearer SECRET",
        "http.response.header.set_cookie": "SECRET",
        "user.ip_address": "203.0.113.7",
        "client.address": "203.0.113.7",
        "network.peer.address": "203.0.113.7",
        "http.request.method": "POST",
      },
    });
    expect(JSON.stringify(span)).not.toMatch(/SECRET|203\.0\.113\.7/);
    expect(span.attributes["http.request.method"]).toBe("POST");
  });

  it("switches off default data collection and trace propagation", () => {
    const dc = sentryScrubOptions.dataCollection;
    expect(dc).toMatchObject({ userInfo: false, cookies: false, httpBodies: [], urlQueryParams: false, stackFrameVariables: false });
    expect(dc.httpHeaders).toEqual({ request: false, response: false });
    expect(sentryScrubOptions.tracePropagationTargets).toEqual([]);
  });

  it("keeps inbound server spans", () => {
    const span = scrubSpan({ name: "POST /n/[publicId]", attributes: { "sentry.op": "http.server", "url.path": "/n/abc" } });
    expect(span.attributes["url.path"]).toBe("/n/abc");
  });
});

describe("otel span scrub", () => {
  function span(kind: number, attributes: Record<string, unknown>, name = "span") {
    return {
      kind,
      name,
      attributes,
      setAttribute(k: string, v: string) { attributes[k] = v; },
      updateName(n: string) { this.name = n; },
    };
  }

  it("scrubs URLs in the span name and next.span_name (Next.js fetch spans)", () => {
    const s = span(2, { "next.span_name": `fetch POST ${TOKEN_URL}`, "http.url": TOKEN_URL }, `fetch POST ${TOKEN_URL}`);
    scrubOtelSpan(s);
    expect(s.name).toBe("fetch POST https://api.telegram.org");
    expect(JSON.stringify(s.attributes)).not.toContain("SECRET");
  });

  it("reduces outgoing (client) span URLs to their origin", () => {
    const s = span(2, { "url.full": TOKEN_URL, "url.path": "/bot123:SECRET/sendMessage", "url.query": "x=1", "server.address": "api.telegram.org" });
    scrubOtelSpan(s);
    expect(JSON.stringify(s.attributes)).not.toContain("SECRET");
    expect(s.attributes["url.full"]).toBe("https://api.telegram.org");
    expect(s.attributes["server.address"]).toBe("api.telegram.org");
  });

  it("strips the query string from inbound spans but keeps the path", () => {
    const s = span(1, { "http.target": "/reset-password?token=SECRET", "url.path": "/reset-password", "url.query": "token=SECRET" });
    scrubOtelSpan(s);
    expect(JSON.stringify(s.attributes)).not.toContain("SECRET");
    expect(s.attributes["http.target"]).toBe("/reset-password");
    expect(s.attributes["url.path"]).toBe("/reset-password");
  });

  it("does not add attributes that were not there", () => {
    const s = span(2, { "http.request.method": "POST" });
    scrubOtelSpan(s);
    expect(s.attributes).toEqual({ "http.request.method": "POST" });
  });
});

describe("secret paths", () => {
  it("redacts reset, invite and invitation tokens and drops the query", () => {
    expect(scrubPath("/api/auth/reset-password/SECRET?callbackURL=/x")).toBe("/api/auth/reset-password/[Filtered]");
    expect(scrubPath("https://app.example.com/invite/SECRET")).toBe("https://app.example.com/invite/[Filtered]");
    expect(scrubPath("GET /accept-invitation/SECRET")).toBe("GET /accept-invitation/[Filtered]");
    expect(scrubPath("/reset-password?token=SECRET")).toBe("/reset-password");
    expect(scrubPath("/webhooks/abc")).toBe("/webhooks/abc");
  });

  it("redacts token paths on inbound otel spans", () => {
    const attributes: Record<string, unknown> = { "url.path": "/invite/SECRET", "http.target": "/invite/SECRET?x=1" };
    const s = {
      kind: 1, name: "GET /invite/SECRET", attributes,
      setAttribute(k: string, v: string) { attributes[k] = v; },
      updateName(n: string) { this.name = n; },
    };
    scrubOtelSpan(s);
    expect(JSON.stringify(s)).not.toContain("SECRET");
  });

  it("strips request headers, cookies, body and secret paths from sentry events", () => {
    const event = scrubEvent({
      transaction: "GET /invite/SECRET",
      request: {
        url: "https://app.example.com/api/auth/reset-password/SECRET?callbackURL=/x",
        query_string: "token=SECRET",
        headers: { authorization: "Bearer SECRET" },
        cookies: { session: "SECRET" },
        data: "SECRET",
      },
      breadcrumbs: [
        { category: "navigation", data: { from: "/reset-password?token=SECRET", to: "/invite/SECRET" } },
        { category: "fetch", data: { url: TOKEN_URL } },
      ],
    });
    expect(JSON.stringify(event)).not.toContain("SECRET");
    expect(event.request?.url).toBe("https://app.example.com/api/auth/reset-password/[Filtered]");
  });

  it("drops the client IP but keeps the user id", () => {
    const event = scrubEvent({ user: { id: "user_1", ip_address: "203.0.113.7" } });
    expect(event.user).toEqual({ id: "user_1" });
  });

  it("scrubs the nextjs request_path context set by onRequestError", () => {
    const invite = scrubEvent({ contexts: { nextjs: { request_path: "/invite/SECRET", router_kind: "App Router" } } });
    expect(invite.contexts.nextjs).toEqual({ request_path: "/invite/[Filtered]", router_kind: "App Router" });
    const oauth = scrubEvent({ contexts: { nextjs: { request_path: "/api/auth/callback/github?code=SECRET&state=SECRET" } } });
    expect(oauth.contexts.nextjs.request_path).toBe("/api/auth/callback/github");
  });
});
