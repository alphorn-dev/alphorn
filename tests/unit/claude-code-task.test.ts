import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/channels/claude-code-task";
import { getChannel } from "@/channels/registry";
import { PermanentChannelError } from "@/channels/errors";

const handler = getChannel("claude-code-task")!;
const FIRE_URL = "https://api.anthropic.com/v1/claude_code/routines/trig_01ABCDEFGHJKLMNOPQRSTUVW/fire";
const config = { fireUrl: FIRE_URL, token: "sk-ant-oat01-secret" };
const ctx = { channelId: "c", deliveryId: "d" };

function mockFetch(status = 200, body = '{"type":"routine_fire"}') {
  return vi.fn().mockResolvedValue(new Response(body, { status }));
}

describe("claude-code-task channel", () => {
  let originalFetch: typeof fetch;

  beforeEach(() => {
    process.env.BETTER_AUTH_SECRET = "test-secret";
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("POSTs the notification as text to the fire URL", async () => {
    const fetchMock = mockFetch();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await handler.send(
      config,
      { title: "Disk full", message: "db-1 at 99%", priority: 5, tags: ["prod", "db"] },
      ctx,
    );

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(FIRE_URL);
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({
      Authorization: "Bearer sk-ant-oat01-secret",
      "anthropic-version": "2023-06-01",
      "anthropic-beta": "experimental-cc-routine-2026-04-01",
      "Content-Type": "application/json",
    });
    expect(JSON.parse(init.body)).toEqual({
      text: "Title: Disk full\nPriority: 5\nTags: prod, db\n\ndb-1 at 99%",
    });
  });

  it("omits missing title, priority and tags", async () => {
    const fetchMock = mockFetch();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await handler.send(config, { title: null, message: "just a message" }, ctx);

    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ text: "just a message" });
  });

  it("truncates text to 65,536 characters", async () => {
    const fetchMock = mockFetch();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await handler.send(config, { title: "t", message: "a".repeat(70_000) }, ctx);

    const { text } = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(text).toHaveLength(65_536);
    expect(text.startsWith("Title: t\n\n")).toBe(true);
    expect(text.endsWith("…")).toBe(true);
  });

  it("validates the fire URL and token", () => {
    const parse = (c: object) => handler.configSchema.safeParse(c).success;
    expect(parse(config)).toBe(true);
    expect(parse({ ...config, token: "" })).toBe(false);
    expect(parse({ ...config, fireUrl: "https://evil.example.com/v1/claude_code/routines/trig_01ABC/fire" })).toBe(false);
    expect(parse({ ...config, fireUrl: "https://api.anthropic.com/v1/claude_code/routines/routine_01ABC/fire" })).toBe(false);
    expect(parse({ ...config, fireUrl: "http://api.anthropic.com/v1/claude_code/routines/trig_01ABC/fire" })).toBe(false);
    expect(parse({ ...config, fireUrl: "trig_01ABC" })).toBe(false);
  });

  it("4xx is permanent", async () => {
    globalThis.fetch = mockFetch(401, "bad token") as unknown as typeof fetch;
    await expect(handler.send(config, { title: null, message: "m" }, ctx)).rejects.toBeInstanceOf(
      PermanentChannelError,
    );
  });

  it.each([500, 503])("%i is permanent so the run is not started twice", async (status) => {
    globalThis.fetch = mockFetch(status, "oops") as unknown as typeof fetch;
    const err = await handler.send(config, { title: null, message: "m" }, ctx).catch((e) => e);
    expect(err).toBeInstanceOf(PermanentChannelError);
    expect(err.message).toContain("Not retried");
    expect(err.status).toBe(status);
  });

  it("a 5xx whose body cannot be read is still permanent", async () => {
    const res = new Response("oops", { status: 502 });
    res.text = () => Promise.reject(new TypeError("terminated"));
    globalThis.fetch = vi.fn().mockResolvedValue(res) as unknown as typeof fetch;
    const err = await handler.send(config, { title: null, message: "m" }, ctx).catch((e) => e);
    expect(err).toBeInstanceOf(PermanentChannelError);
  });

  it("a 429 is permanent too, and says it was rejected rather than possibly sent", async () => {
    globalThis.fetch = mockFetch(429, "slow down") as unknown as typeof fetch;
    const err = await handler.send(config, { title: null, message: "m" }, ctx).catch((e) => e);
    expect(err).toBeInstanceOf(PermanentChannelError);
    expect(err.message).toContain("Rate limited, not sent");
    expect(err.message).not.toContain("duplicate");
    expect(err.status).toBe(429);
  });

  it("rejects a token with a line break and keeps the token out of a request error", async () => {
    expect(handler.configSchema.safeParse({ ...config, token: "sk-ant-oat01-abc\ndef" }).success).toBe(false);
    globalThis.fetch = vi
      .fn()
      .mockRejectedValue(new TypeError('Headers.append: "Bearer SECRET" is an invalid header value.')) as unknown as typeof fetch;
    const err = await handler.send(config, { title: null, message: "m" }, ctx).catch((e) => e);
    expect(err.message).not.toContain("SECRET");
  });

  it("is marked at-most-once for the worker", () => {
    expect(handler.atMostOnce).toBe(true);
  });

  it("a timeout is permanent so the run is not started twice", async () => {
    globalThis.fetch = vi
      .fn()
      .mockRejectedValue(new DOMException("The operation was aborted due to timeout", "TimeoutError")) as unknown as typeof fetch;
    const err = await handler.send(config, { title: null, message: "m" }, ctx).catch((e) => e);
    expect(err).toBeInstanceOf(PermanentChannelError);
    expect(err.message).toContain("Not retried");
  });
});
