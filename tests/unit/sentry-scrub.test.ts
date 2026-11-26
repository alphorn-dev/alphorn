import { describe, expect, it } from "vitest";
import { scrubBreadcrumb, scrubSpan } from "@/lib/sentry-scrub";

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
