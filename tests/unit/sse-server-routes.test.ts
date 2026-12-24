import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { connect, type AddressInfo, type Socket } from "node:net";
import { getConnectionCount } from "@/lib/sse/connection-registry";

// Lookups of "slow" wait until the test releases them.
const slowLookup = vi.hoisted(() => ({ started: () => {}, released: Promise.resolve() }));

vi.mock("@/lib/db", () => ({
  prisma: {
    channel: {
      findUnique: vi.fn(async ({ where }: { where: { publicId: string } }) => {
        if (where.publicId === "slow") {
          slowLookup.started();
          await slowLookup.released;
        }
        return where.publicId === "missing"
          ? null
          : { id: "ch_1", publicId: where.publicId, type: "sse", enabled: true };
      }),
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

const config = { format: "json", includePriority: true, includeTags: true, includePayload: true };

function publishTo(publicId: string, payload: Record<string, unknown>) {
  return fetch(`${base}/publish/${publicId}`, {
    method: "POST",
    headers: { Authorization: "Bearer test-secret" },
    body: JSON.stringify({ notification: { title: "t", message: "m", payload }, config }),
  });
}

// A client that sends the request and never reads the answer.
async function openStalled(publicId: string): Promise<Socket> {
  const socket = connect((server.address() as AddressInfo).port, "127.0.0.1");
  socket.on("error", () => {});
  socket.pause();
  await new Promise<void>((resolve) => socket.once("connect", () => resolve()));
  socket.write(`GET /stream/${publicId} HTTP/1.1\r\nHost: x\r\n\r\n`);
  return socket;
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

  it("reports a stream's connection count to callers with the internal secret only", async () => {
    const url = `${base}/connections/counted`;
    expect((await fetch(url)).status).toBe(401);
    const count = async () =>
      (await fetch(url, { headers: { Authorization: "Bearer test-secret" } })).json();
    expect(await count()).toEqual({ count: 0 });

    const controller = new AbortController();
    await fetch(`${base}/stream/counted`, { signal: controller.signal });
    expect(await count()).toEqual({ count: 1 });
    controller.abort();
  });

  it("disconnects a client that stops reading", async () => {
    const socket = await openStalled("stalled");
    await vi.waitFor(() => expect(getConnectionCount("stalled")).toBe(1));

    const payload = { a: "x".repeat(1_000_000) };
    // Far more than the socket buffers of both sides plus the limit.
    for (let i = 0; i < 60 && getConnectionCount("stalled") > 0; i++) {
      expect((await publishTo("stalled", payload)).status).toBe(200);
    }

    expect(getConnectionCount("stalled")).toBe(0);
    socket.destroy();
  });

  // 3-byte characters: chunk boundaries of the publish request fall inside them.
  it.each(["x", "\u20ac"])("delivers payloads of %s at the receiver's limit to a client that reads", async (char) => {
    const controller = new AbortController();
    const res = await fetch(`${base}/stream/healthy`, { signal: controller.signal });
    const payload = { a: char.repeat(Math.floor((1024 * 1024 - 8) / Buffer.byteLength(char))) };
    const published = await Promise.all([1, 2, 3].map(() => publishTo("healthy", payload)));
    expect(published.map((r) => r.status)).toEqual([200, 200, 200]);

    const events: string[] = [];
    let text = "";
    const decoder = new TextDecoder();
    const reader = res.body!.getReader();
    while (events.length < 3) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
      const parts = text.split("\n\n");
      text = parts.pop()!;
      events.push(...parts.filter((p) => p.startsWith("data: ")));
    }
    // Not toEqual on the whole string: a failure would print megabytes.
    expect(events.map((e) => JSON.parse(e.slice(6)).payload.a === payload.a)).toEqual([true, true, true]);
    controller.abort();
  });

  it("does not register a client that disconnected during the channel lookup", async () => {
    let release = () => {};
    slowLookup.released = new Promise((resolve) => (release = resolve));
    const started = new Promise<void>((resolve) => (slowLookup.started = resolve));
    const serverSide = new Promise<Socket>((resolve) => server.once("connection", resolve));

    const socket = await openStalled("slow");
    const closed = new Promise((resolve) => void serverSide.then((s) => s.once("close", resolve)));
    await started;
    socket.destroy();
    await closed;
    release();
    await new Promise((resolve) => setImmediate(resolve));

    expect(getConnectionCount("slow")).toBe(0);
  });
});
