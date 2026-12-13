import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/channels/github-issue";
import { getChannel } from "@/channels/registry";
import { PermanentChannelError } from "@/channels/errors";

const handler = getChannel("github-issue")!;
const config = { token: "github_pat_secret", repository: "acme/web", labels: "", assignCopilot: false };
const ctx = { channelId: "c", deliveryId: "d" };

function mockFetch(status = 201, body = '{"number":1}') {
  return vi.fn().mockResolvedValue(new Response(body, { status }));
}

async function sentBody(cfg: object, notification: Parameters<typeof handler.send>[1]) {
  const fetchMock = mockFetch();
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  await handler.send(handler.configSchema.parse(cfg), notification, ctx);
  return JSON.parse(fetchMock.mock.calls[0][1].body);
}

describe("github-issue channel", () => {
  let originalFetch: typeof fetch;

  beforeEach(() => {
    process.env.BETTER_AUTH_SECRET = "test-secret";
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("creates an issue with title, body, priority and tags", async () => {
    const fetchMock = mockFetch();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await handler.send(
      config,
      { title: "Disk full", message: "db-1 at 99%", priority: 4, tags: ["prod", "db"] },
      ctx,
    );

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.github.com/repos/acme/web/issues");
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({
      Authorization: "Bearer github_pat_secret",
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "Content-Type": "application/json",
    });
    expect(JSON.parse(init.body)).toEqual({
      title: "Disk full",
      body: "db-1 at 99%\n\nPriority: 4\nTags: prod, db",
    });
  });

  it("uses the first message line as title when there is none", async () => {
    const body = await sentBody(config, { title: null, message: "\nfirst line\nsecond line" });
    expect(body.title).toBe("first line");
    expect(body.body).toBe("\nfirst line\nsecond line");
  });

  it("truncates title to 256 and body to 65,536 characters, keeping priority", async () => {
    const body = await sentBody(config, { title: "t".repeat(300), message: "m".repeat(70_000), priority: 5 });
    expect(body.title).toHaveLength(256);
    expect(body.body).toHaveLength(65_536);
    expect(body.body.endsWith("…\n\nPriority: 5")).toBe(true);
  });

  it("parses comma-separated labels", async () => {
    const body = await sentBody({ ...config, labels: " alert, prod ,,ai " }, { title: "t", message: "m" });
    expect(body.labels).toEqual(["alert", "prod", "ai"]);
  });

  it("assigns Copilot only when switched on", async () => {
    expect((await sentBody(config, { title: "t", message: "m" })).assignees).toBeUndefined();
    const on = await sentBody({ ...config, assignCopilot: true }, { title: "t", message: "m" });
    expect(on.assignees).toEqual(["copilot-swe-agent[bot]"]);
  });

  it("validates token and repository", () => {
    const parse = (c: object) => handler.configSchema.safeParse(c).success;
    expect(parse({ token: "t", repository: "acme/web" })).toBe(true);
    expect(parse({ token: "t", repository: "my-org/my-repo_1.x" })).toBe(true);
    expect(parse({ token: "t", repository: "acme/.." })).toBe(false);
    expect(parse({ token: "", repository: "acme/web" })).toBe(false);
    expect(parse({ token: "t", repository: "acme" })).toBe(false);
    expect(parse({ token: "t", repository: "acme/web/issues" })).toBe(false);
    expect(parse({ token: "t", repository: "https://github.com/acme/web" })).toBe(false);
    expect(parse({ token: "t", repository: "../x" })).toBe(false);
  });

  it("4xx is permanent", async () => {
    globalThis.fetch = mockFetch(404, "Not Found") as unknown as typeof fetch;
    await expect(handler.send(config, { title: "t", message: "m" }, ctx)).rejects.toBeInstanceOf(
      PermanentChannelError,
    );
  });

  it("a 502 is permanent so the issue is not created twice", async () => {
    globalThis.fetch = mockFetch(502, "oops") as unknown as typeof fetch;
    const err = await handler.send(config, { title: "t", message: "m" }, ctx).catch((e) => e);
    expect(err).toBeInstanceOf(PermanentChannelError);
    expect(err.message).toContain("Not retried");
  });

  it("a 429 is permanent too, and says it was rejected rather than possibly sent", async () => {
    globalThis.fetch = mockFetch(429, "rate limited") as unknown as typeof fetch;
    const err = await handler.send(config, { title: "t", message: "m" }, ctx).catch((e) => e);
    expect(err).toBeInstanceOf(PermanentChannelError);
    expect(err.message).toContain("Rate limited, not sent");
  });

  it("rejects a token with a line break and is marked at-most-once", () => {
    expect(handler.configSchema.safeParse({ ...config, token: "github_pat_abc\ndef" }).success).toBe(false);
    expect(handler.atMostOnce).toBe(true);
  });

  it("a network error is permanent so the issue is not created twice", async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new TypeError("fetch failed")) as unknown as typeof fetch;
    const err = await handler.send(config, { title: "t", message: "m" }, ctx).catch((e) => e);
    expect(err).toBeInstanceOf(PermanentChannelError);
    expect(err.message).toContain("Not retried");
  });
});
