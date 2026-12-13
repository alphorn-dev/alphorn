import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/channels/twilio-sms";
import { getChannel } from "@/channels/registry";
import { PermanentChannelError } from "@/channels/errors";

const handler = getChannel("twilio-sms")!;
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
const config = { accountSid: "AC1", authToken: "secret", from: "+100", to: "+200" };

describe("twilio-sms channel", () => {
  it("validates config", () => {
    expect(handler.configSchema.safeParse(config).success).toBe(true);
    expect(handler.configSchema.safeParse({ ...config, to: "" }).success).toBe(false);
  });

  it("posts form body with basic auth and truncates", async () => {
    const m = mockFetch();
    await handler.send(config, { title: "T", message: "m".repeat(2000) }, ctx);
    expect(m.mock.calls[0][0]).toBe("https://api.twilio.com/2010-04-01/Accounts/AC1/Messages.json");
    const init = m.mock.calls[0][1];
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toMatch(/^Basic /);
    const p = init.body as URLSearchParams;
    expect(p.get("To")).toBe("+200");
    expect(p.get("From")).toBe("+100");
    expect(p.get("Body")!.startsWith("T: ")).toBe(true);
    expect(p.get("Body")!.length).toBeLessThanOrEqual(1600);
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
