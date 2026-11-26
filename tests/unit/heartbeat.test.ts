import { afterEach, describe, expect, it, vi } from "vitest";
import { heartbeat } from "@/lib/heartbeat";

const URL = "https://pulseward.example/api/v1/uptime/heartbeat/tok123";

describe("heartbeat", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("does nothing without a URL", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await heartbeat(undefined, "success");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("pings the URL on success and <url>/fail with the message as POST body", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response());
    vi.stubGlobal("fetch", fetchMock);
    await heartbeat(URL, "success");
    await heartbeat(`${URL}/`, "fail", "Sweep failed");
    expect(fetchMock.mock.calls[0][0]).toBe(URL);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: "GET" });
    expect(fetchMock.mock.calls[1][0]).toBe(`${URL}/fail`);
    expect(fetchMock.mock.calls[1][1]).toMatchObject({ method: "POST", body: "Sweep failed" });
  });

  it("swallows network errors", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("fetch failed")));
    await expect(heartbeat(URL, "start")).resolves.toBeUndefined();
  });
});
