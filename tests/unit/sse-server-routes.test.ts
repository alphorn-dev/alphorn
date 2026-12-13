import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AddressInfo } from "node:net";

vi.mock("@/lib/db", () => ({
  prisma: {
    channel: {
      findUnique: vi.fn(async ({ where }: { where: { publicId: string } }) =>
        where.publicId === "live"
          ? { id: "ch_1", publicId: "live", type: "sse", enabled: true }
          : null,
      ),
    },
  },
}));

const { createSseServer } = await import("@/sse-server/server");

const server = createSseServer("test-secret");
let base = "";

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

async function openStream(path: string) {
  const controller = new AbortController();
  const res = await fetch(base + path, { signal: controller.signal });
  controller.abort();
  return res;
}

describe("standalone SSE server", () => {
  it("answers GET /health without auth", async () => {
    const res = await fetch(`${base}/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok" });
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it.each(["/stream/live", "/api/stream/live"])("streams on %s", async (path) => {
    const res = await openStream(path);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/event-stream");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("404s unknown channels and other paths", async () => {
    expect((await fetch(`${base}/api/stream/missing`)).status).toBe(404);
    expect((await fetch(`${base}/foo/stream/live`)).status).toBe(404);
  });

  it("rejects publish without the internal secret", async () => {
    const res = await fetch(`${base}/publish/live`, { method: "POST", body: "{}" });
    expect(res.status).toBe(401);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  });
});
