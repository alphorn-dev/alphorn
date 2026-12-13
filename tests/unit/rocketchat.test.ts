import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/channels/rocketchat";
import { getChannel } from "@/channels/registry";
import { PermanentChannelError } from "@/channels/errors";

const handler = getChannel("rocketchat")!;
const ctx = { channelId: "c", deliveryId: "d", trace: [] };
let originalFetch: typeof fetch;
beforeEach(() => {
  process.env.BETTER_AUTH_SECRET = "test-secret";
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
const config = { webhookUrl: "https://chat.example.com/hooks/x/y" };
const call = (m: ReturnType<typeof mockFetch>) => m.mock.calls[0][1] as { method: string; headers: Record<string, string>; body: string };

describe("rocketchat channel", () => {
  it("validates config", () => {
    expect(handler.configSchema.safeParse(config).success).toBe(true);
    expect(handler.configSchema.safeParse({ webhookUrl: "nope" }).success).toBe(false);
  });

  it("posts text with bold title and truncates", async () => {
    const m = mockFetch();
    await handler.send(config, { title: "T", message: "hi" }, ctx);
    expect(JSON.parse(call(m).body).text).toBe("**T**\nhi");
    const m2 = mockFetch();
    await handler.send(config, { title: null, message: "m".repeat(20000) }, ctx);
    expect(JSON.parse(call(m2).body).text.length).toBeLessThanOrEqual(16383);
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
