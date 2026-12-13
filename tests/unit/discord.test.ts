import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/channels/discord";
import { getChannel } from "@/channels/registry";
import { PermanentChannelError } from "@/channels/errors";

const handler = getChannel("discord")!;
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
const config = { webhookUrl: "https://discord.com/api/webhooks/1/abc" };

describe("discord channel", () => {
  it("validates config", () => {
    expect(handler.configSchema.safeParse(config).success).toBe(true);
    expect(handler.configSchema.safeParse({ webhookUrl: "https://evil.example.com/x" }).success).toBe(false);
  });

  it("posts an embed and truncates", async () => {
    const m = mockFetch();
    await handler.send(config, { title: "T".repeat(300), message: "m".repeat(5000) }, ctx);
    expect(m.mock.calls[0][0]).toBe(config.webhookUrl);
    const init = m.mock.calls[0][1];
    expect(init.method).toBe("POST");
    const embed = JSON.parse(init.body).embeds[0];
    expect(embed.title.length).toBeLessThanOrEqual(256);
    expect(embed.description.length).toBeLessThanOrEqual(4096);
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
