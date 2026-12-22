import { describe, expect, it } from "vitest";
import { throwIfNotOk } from "@/channels/errors";

async function retryAfterMs(status: number, header?: string, body = ""): Promise<unknown> {
  const res = new Response(body, { status, headers: header === undefined ? {} : { "Retry-After": header } });
  const err = await throwIfNotOk(res, "Test").catch((e: unknown) => e);
  return (err as { retryAfterMs?: number }).retryAfterMs;
}

describe("Retry-After of a 429", () => {
  it.each([
    ["30", 30_000],
    ["0.5", 500],
    ["-5", 0],
    ["Wed, 21 Oct 2015 07:28:00 GMT", 0],
    ["soon", undefined],
    [undefined, undefined],
  ])("reads the header %s", async (header, expected) => {
    expect(await retryAfterMs(429, header)).toBe(expected);
  });

  it("reads an HTTP date in the future", async () => {
    const ms = await retryAfterMs(429, new Date(Date.now() + 60_000).toUTCString());
    expect(ms).toBeGreaterThan(55_000);
    expect(ms).toBeLessThanOrEqual(60_000);
  });

  it("falls back to retry_after in the body", async () => {
    expect(await retryAfterMs(429, undefined, '{"ok":false,"parameters":{"retry_after":7}}')).toBe(7_000);
  });

  it("ignores it on other errors", async () => {
    expect(await retryAfterMs(503, "30")).toBeUndefined();
  });
});
