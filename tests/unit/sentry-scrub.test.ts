import { describe, expect, it } from "vitest";
import { scrubBreadcrumb, scrubOtelSpan, scrubSpan } from "@/lib/sentry-scrub";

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

  it("keeps inbound server spans", () => {
    const span = scrubSpan({ name: "POST /n/[publicId]", attributes: { "sentry.op": "http.server", "url.path": "/n/abc" } });
    expect(span.attributes["url.path"]).toBe("/n/abc");
  });
});

describe("otel span scrub", () => {
  function span(kind: number, attributes: Record<string, unknown>) {
    return { kind, attributes, setAttribute(k: string, v: string) { attributes[k] = v; } };
  }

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
