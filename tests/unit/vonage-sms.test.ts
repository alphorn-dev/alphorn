import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/channels/vonage-sms";
import { getChannel } from "@/channels/registry";
import { PermanentChannelError } from "@/channels/errors";

const handler = getChannel("vonage-sms")!;
const config = { apiKey: "k", apiSecret: "s", from: "Alphorn", to: "123" };

function mockFetch(status: string, errorText?: string) {
  const body = JSON.stringify({
    messages: [{ status, ...(errorText ? { "error-text": errorText } : {}) }],
  });
  return vi.fn().mockResolvedValue(new Response(body, { status: 200 }));
}

function send() {
  return handler.send(
    config,
    { title: "t", message: "m" },
    { channelId: "c", deliveryId: "d" }
  );
}

describe("vonage-sms channel", () => {
  let originalFetch: typeof fetch;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("resolves on status 0", async () => {
    globalThis.fetch = mockFetch("0") as unknown as typeof fetch;
    await expect(send()).resolves.toBeUndefined();
  });

  it("throws PermanentChannelError on statuses 2, 3, 4, 15", async () => {
    for (const status of ["2", "3", "4", "15"]) {
      globalThis.fetch = mockFetch(status, "bad config") as unknown as typeof fetch;
      await expect(send()).rejects.toBeInstanceOf(PermanentChannelError);
    }
  });

  it("throws a regular Error on status 1 (throttled)", async () => {
    globalThis.fetch = mockFetch("1", "Throttled") as unknown as typeof fetch;
    const promise = send();
    await expect(promise).rejects.toThrow(/Throttled/);
    await expect(promise).rejects.not.toBeInstanceOf(PermanentChannelError);
  });

  it("throws a regular Error on other non-zero statuses", async () => {
    globalThis.fetch = mockFetch("5") as unknown as typeof fetch;
    const promise = send();
    await expect(promise).rejects.toThrow(/Unknown error/);
    await expect(promise).rejects.not.toBeInstanceOf(PermanentChannelError);
  });

  async function sentWith(message: string) {
    const fetchMock = mockFetch("0");
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    await handler.send(config, { title: null, message }, { channelId: "c", deliveryId: "d" });
    return JSON.parse(fetchMock.mock.calls[0][1].body);
  }

  it("sends text outside the GSM alphabet as unicode", async () => {
    expect((await sentWith("Grüße {€} @ 5\n")).type).toBeUndefined();
    for (const text of ["Привет", "fire 🚨", "“quoted”"]) {
      expect(await sentWith(text)).toMatchObject({ type: "unicode", text });
    }
  });

  it("caps the length without turning GSM text into unicode", async () => {
    const gsm = await sentWith("a".repeat(4000));
    expect(gsm.text).toBe("a".repeat(1597) + "...");
    expect(gsm.type).toBeUndefined();
    expect((await sentWith("я".repeat(4000))).text).toHaveLength(1600);
  });

  function mockParts(...statuses: string[]) {
    const body = JSON.stringify({ messages: statuses.map((status) => ({ status, "error-text": `e${status}` })) });
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(body)) as unknown as typeof fetch;
  }

  it("never retries when some parts were already sent", async () => {
    mockParts("0", "1", "0");
    const promise = send();
    await expect(promise).rejects.toBeInstanceOf(PermanentChannelError);
    await expect(promise).rejects.toThrow(/e1.*1 of 3 parts/);
  });

  it("retries when no part was sent", async () => {
    mockParts("1", "1");
    await expect(send()).rejects.not.toBeInstanceOf(PermanentChannelError);
  });

  it("does not retry a barred or deactivated number", async () => {
    for (const status of ["7", "12", "29", "33"]) {
      mockParts(status);
      await expect(send()).rejects.toBeInstanceOf(PermanentChannelError);
    }
  });
});
