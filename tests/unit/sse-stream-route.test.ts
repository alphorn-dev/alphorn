import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createServer } from "node:http";
import { connect, type AddressInfo } from "node:net";
import { NextRequest } from "next/server";
// What Next itself uses to send a route handler's response, so backpressure and aborts are real.
import { pipeToNodeResponse } from "next/dist/server/pipe-readable";
import { signalFromNodeResponse } from "next/dist/server/web/spec-extension/adapters/next-request";
import { getConnectionCount, publish } from "@/lib/sse/connection-registry";

const lookup = vi.hoisted(() => ({ before: async () => {} }));

vi.mock("@/lib/db", () => ({
  prisma: {
    channel: {
      findUnique: vi.fn(async ({ where }: { where: { publicId: string } }) => {
        await lookup.before();
        return { id: "ch_1", publicId: where.publicId, type: "sse", enabled: true };
      }),
    },
  },
}));

const { GET } = await import("@/app/api/stream/[publicId]/route");

const server = createServer(async (req, res) => {
  const publicId = req.url!.slice(1);
  const response = await GET(
    new NextRequest(`http://localhost/api/stream/${publicId}`, { signal: signalFromNodeResponse(res) }),
    { params: Promise.resolve({ publicId }) },
  );
  res.writeHead(response.status, Object.fromEntries(response.headers));
  // Rejects when the stream is aborted, like in Next, which logs it.
  await pipeToNodeResponse(response.body!, res).catch(() => {});
});

beforeAll(() => new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve)));
afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

const port = () => (server.address() as AddressInfo).port;
const event = `data: ${"x".repeat(1_000_000)}\n\n`;

describe("embedded SSE stream", () => {
  it("drops the backlog of a client that stops reading and closes the connection", async () => {
    const socket = connect(port(), "127.0.0.1");
    socket.on("error", () => {});
    let received = 0;
    socket.on("data", (chunk) => (received += chunk.length));
    socket.pause();
    const closed = new Promise((resolve) => socket.once("close", resolve));
    socket.write("GET /stalled HTTP/1.1\r\nHost: x\r\n\r\n");
    await vi.waitFor(() => expect(getConnectionCount("stalled")).toBe(1));

    for (let i = 0; i < 60; i++) {
      publish("stalled", event);
      await new Promise((resolve) => setImmediate(resolve));
    }
    // Next can't close the socket while its buffer is full. Until then the client keeps its
    // slot in the connection limits, or it could open the next stream and stall that too.
    expect(getConnectionCount("stalled")).toBe(1);

    socket.resume();
    await closed;
    expect(received).toBeLessThan(30 * event.length);
    await vi.waitFor(() => expect(getConnectionCount("stalled")).toBe(0));
  });

  it("frees the slot when a stalled client disconnects", async () => {
    const socket = connect(port(), "127.0.0.1");
    socket.on("error", () => {});
    socket.pause();
    socket.write("GET /gone HTTP/1.1\r\nHost: x\r\n\r\n");
    await vi.waitFor(() => expect(getConnectionCount("gone")).toBe(1));
    for (let i = 0; i < 30; i++) {
      publish("gone", event);
      await new Promise((resolve) => setImmediate(resolve));
    }
    socket.destroy();
    await vi.waitFor(() => expect(getConnectionCount("gone")).toBe(0));
  });

  it("keeps a client that reads a burst of large events", async () => {
    const controller = new AbortController();
    const res = await fetch(`http://127.0.0.1:${port()}/healthy`, { signal: controller.signal });
    for (let i = 0; i < 4; i++) publish("healthy", event);

    let received = 0;
    const reader = res.body!.getReader();
    while (received < 4 * event.length) {
      const { value, done } = await reader.read();
      if (done) break;
      received += value.length;
    }
    expect(received).toBeGreaterThanOrEqual(4 * event.length);
    expect(getConnectionCount("healthy")).toBe(1);
    controller.abort();
    await vi.waitFor(() => expect(getConnectionCount("healthy")).toBe(0));
  });

  it("does not keep a client that disconnected during the channel lookup", async () => {
    const controller = new AbortController();
    lookup.before = async () => controller.abort();
    await GET(new NextRequest("http://localhost/api/stream/slow", { signal: controller.signal }), {
      params: Promise.resolve({ publicId: "slow" }),
    });
    lookup.before = async () => {};
    expect(getConnectionCount("slow")).toBe(0);
  });
});
