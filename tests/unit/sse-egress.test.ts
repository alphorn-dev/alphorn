import { createServer, type Server } from "http";
import type { AddressInfo } from "net";
import { getGlobalDispatcher, setGlobalDispatcher } from "undici";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import "@/channels/sse";
import "@/channels/webhook";
import { getChannel } from "@/channels/registry";
import { configureEgressProxy } from "@/lib/http/egress";

// A proxy that refuses everything, as smokescreen does for private addresses.
const proxied: string[] = [];
const published: string[] = [];
const servers: Server[] = [];
const previous = getGlobalDispatcher();
let sseUrl: string;

async function listen(server: Server): Promise<string> {
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

beforeAll(async () => {
  const proxy = createServer((req, res) => {
    proxied.push(req.url ?? "");
    res.writeHead(407).end();
  });
  proxy.on("connect", (req, socket) => {
    proxied.push(req.url ?? "");
    socket.end("HTTP/1.1 407 Request Rejected by Proxy\r\n\r\n");
  });
  sseUrl = await listen(createServer((req, res) => {
    published.push(req.url ?? "");
    res.end("{}");
  }));
  vi.stubEnv("EGRESS_PROXY_URL", await listen(proxy));
  vi.stubEnv("BETTER_AUTH_URL", "https://app.example.com");
  vi.stubEnv("BETTER_AUTH_SECRET", "test-secret");
  vi.stubEnv("SSE_MODE", "standalone");
  vi.stubEnv("SSE_SERVER_URL", sseUrl);
  vi.stubEnv("SSE_INTERNAL_SECRET", "secret");
  configureEgressProxy();
});

afterAll(() => {
  setGlobalDispatcher(previous);
  for (const server of servers) server.close();
});

const context = { channelId: "c", channelPublicId: "pub_c", deliveryId: "d" };

it("publishes to the SSE server directly", async () => {
  const sse = getChannel("sse")!;
  await sse.send(sse.configSchema.parse({}), { title: "t", message: "m" }, context);
  expect(published).toEqual(["/publish/pub_c"]);
  expect(proxied).toEqual([]);
});

it("still sends a user's channel with the same URL through the proxy", async () => {
  const webhook = getChannel("webhook")!;
  const config = webhook.configSchema.parse({ url: `${sseUrl}/publish/pub_c` });
  await expect(webhook.send(config, { title: "t", message: "m" }, context)).rejects.toThrow();
  expect(proxied).toHaveLength(1);
  expect(published).toHaveLength(1);
});
