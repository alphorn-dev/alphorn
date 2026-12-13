import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/channels/pagerduty";
import { getChannel } from "@/channels/registry";
import { PermanentChannelError } from "@/channels/errors";

const handler = getChannel("pagerduty")!;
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
const config = { routingKey: "rk", severity: "error" as const };

describe("pagerduty channel", () => {
  it("validates config and defaults severity", () => {
    expect(handler.configSchema.parse({ routingKey: "rk" })).toMatchObject({ severity: "error" });
    expect(handler.configSchema.safeParse({ routingKey: "rk", severity: "bad" }).success).toBe(false);
  });

  it("posts a trigger event and truncates the summary", async () => {
    const m = mockFetch();
    await handler.send(config, { title: "T", message: "m".repeat(2000), priority: 5 }, ctx);
    expect(m.mock.calls[0][0]).toBe("https://events.pagerduty.com/v2/enqueue");
    const init = m.mock.calls[0][1];
    expect(init.method).toBe("POST");
    const body = JSON.parse(init.body);
    expect(body.routing_key).toBe("rk");
    expect(body.event_action).toBe("trigger");
    expect(body.payload.summary.length).toBeLessThanOrEqual(1024);
    expect(body.payload.severity).toBe("critical");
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
