import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/channels/pushover";
import { getChannel } from "@/channels/registry";
import { PermanentChannelError } from "@/channels/errors";

const handler = getChannel("pushover")!;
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
const config = { apiToken: "tok", userKey: "usr" };

describe("pushover channel", () => {
  it("validates config", () => {
    expect(handler.configSchema.safeParse(config).success).toBe(true);
    expect(handler.configSchema.safeParse({ apiToken: "" , userKey: "u" }).success).toBe(false);
  });

  it("posts form params, truncates and maps priority", async () => {
    const m = mockFetch();
    await handler.send(config, { title: "T", message: "m".repeat(2000), priority: 5 }, ctx);
    expect(m.mock.calls[0][0]).toBe("https://api.pushover.net/1/messages.json");
    const init = m.mock.calls[0][1];
    expect(init.method).toBe("POST");
    const p = init.body as URLSearchParams;
    expect(p.get("token")).toBe("tok");
    expect(p.get("user")).toBe("usr");
    expect(p.get("title")).toBe("T");
    expect(p.get("message")!.length).toBeLessThanOrEqual(1024);
    expect(p.get("priority")).toBe("2");
    expect(p.get("retry")).toBe("60");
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
