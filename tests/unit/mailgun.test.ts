import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/channels/mailgun";
import { getChannel } from "@/channels/registry";
import { PermanentChannelError } from "@/channels/errors";

const handler = getChannel("mailgun")!;
const ctx = { channelId: "c", deliveryId: "d", trace: [] };
let originalFetch: typeof fetch;
beforeEach(() => {
  process.env.BETTER_AUTH_URL = "https://app.example.com";
  originalFetch = globalThis.fetch;
});
afterEach(() => {
  globalThis.fetch = originalFetch;
});
function mockFetch(status = 200) {
  const m = vi.fn().mockResolvedValue(new Response("{}", { status }));
  globalThis.fetch = m as unknown as typeof fetch;
  return m;
}
const config = { apiKey: "k", domain: "mg.example.com", region: "us" as const, from: "a@example.com", to: "b@example.com" };

describe("mailgun channel", () => {
  it("validates config", () => {
    expect(handler.configSchema.safeParse(config).success).toBe(true);
    expect(handler.configSchema.safeParse({ ...config, region: "asia" }).success).toBe(false);
  });

  it("posts form body to the region endpoint with basic auth", async () => {
    const m = mockFetch();
    await handler.send({ ...config, region: "eu" }, { title: "T", message: "hello" }, ctx);
    expect(m.mock.calls[0][0]).toBe("https://api.eu.mailgun.net/v3/mg.example.com/messages");
    const init = m.mock.calls[0][1];
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toMatch(/^Basic /);
    const p = init.body as URLSearchParams;
    expect(p.get("to")).toBe("b@example.com");
    expect(p.get("text")).toBe("hello");
    expect(p.get("subject")!.length).toBeLessThanOrEqual(998);
  });

  it("throws a retryable error on 5xx", async () => {
    mockFetch(503);
    const err = await handler.send(config, { title: "t", message: "m" }, ctx).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(PermanentChannelError);
  });

  it("throws PermanentChannelError on 4xx", async () => {
    mockFetch(401);
    await expect(handler.send(config, { title: "t", message: "m" }, ctx)).rejects.toBeInstanceOf(PermanentChannelError);
  });
});
