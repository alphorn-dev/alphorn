import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/channels/teams";
import { getChannel } from "@/channels/registry";
import { PermanentChannelError } from "@/channels/errors";

const handler = getChannel("teams")!;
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
const config = { webhookUrl: "https://example.webhook.office.com/webhookb2/x" };
const call = (m: ReturnType<typeof mockFetch>) => m.mock.calls[0][1] as { method: string; headers: Record<string, string>; body: string };

describe("teams channel", () => {
  it("validates config", () => {
    expect(handler.configSchema.safeParse(config).success).toBe(true);
    expect(handler.configSchema.safeParse({ webhookUrl: "nope" }).success).toBe(false);
  });

  it("posts an adaptive card and truncates", async () => {
    const m = mockFetch();
    await handler.send(config, { title: "T", message: "m".repeat(30000) }, ctx);
    const init = call(m);
    expect(init.method).toBe("POST");
    const body = JSON.parse(init.body).attachments[0].content.body;
    expect(body[0].text).toBe("T");
    expect(body[1].text.length).toBeLessThanOrEqual(28000);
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
