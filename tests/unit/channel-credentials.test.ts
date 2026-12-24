import { createServer, type Server } from "http";
import type { AddressInfo } from "net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import "@/channels/gotify";
import "@/channels/webhook";
import { postAtMostOnce } from "@/channels/at-most-once";
import { isPermanentChannelError, throwIfNotOk } from "@/channels/errors";
import { fetchWithTimeout } from "@/channels/fetch";
import { getChannel } from "@/channels/registry";

vi.stubEnv("BETTER_AUTH_URL", "https://app.example.com");
vi.stubEnv("BETTER_AUTH_SECRET", "test-secret");

// Answers like Express and debug endpoints do: with the path and the headers of the request.
let server: Server;
let origin: string;
let status = 404;

beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url === "/moved/s3cret-old-path") {
      res.writeHead(307, { Location: "/new" }).end();
      return;
    }
    res.writeHead(status).end(`Cannot ${req.method} ${req.url} channel_not_found ${JSON.stringify(req.headers)} /moved/s3cret-old-path`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => void server.close());

const caught = (p: Promise<unknown>) => p.then(() => undefined, (err: unknown) => err as Error);
const post = async (url: string, headers: Record<string, string> = {}) =>
  throwIfNotOk(await fetchWithTimeout(url, { method: "POST", headers, body: "x" }), "Webhook");

describe("credentials never reach a channel error", () => {
  it.each([
    ["userinfo in the URL", "https://user:s3cret@example.com/hook", {}],
    ["a line break in a token", "https://example.com/hook", { Authorization: "Bearer s3cret\nx" }],
    ["an invalid URL", "https://exa mple.com/s3cret", {}],
  ])("%s", async (_name, url, headers) => {
    const err = await caught(post(url, headers));
    expect(isPermanentChannelError(err)).toBe(true);
    expect(err!.message).not.toContain("s3cret");
    expect(err!.cause).toBeUndefined();
  });

  it("removes path, query and header values a target echoes, and keeps status and reason", async () => {
    const err = await caught(
      post(`${origin}/hooks/T0001/s3cretT0ken99?key=qu%2Fery-secret`, {
        Authorization: `Basic ${btoa("bot:basic-secret")}`,
        "X-Api-Key": "header-secret",
      }),
    );
    expect(err!.message).toContain("Webhook error 404: Cannot POST");
    expect(err!.message).toContain("channel_not_found");
    expect(err!.message).not.toMatch(/s3cretT0ken99|ery-secret|header-secret|basic-secret/);
    expect(err!.message).not.toContain(btoa("bot:basic-secret"));
  });

  it("also after a redirect and for at-most-once channels", async () => {
    const err = await caught(post(`${origin}/moved/s3cret-old-path`));
    expect(err!.message).toContain("404");
    expect(err!.message).not.toContain("s3cret-old-path");
    status = 503;
    const once = await caught(postAtMostOnce(`${origin}/x`, { headers: { Authorization: "Bearer agent-token" } }, "GitHub"));
    status = 404;
    expect(once!.message).toContain("GitHub error 503");
    expect(once!.message).not.toContain("agent-token");
  });

  it("keeps a network error transient", async () => {
    const err = await caught(post("http://127.0.0.1:1/x"));
    expect(isPermanentChannelError(err)).toBe(false);
  });

  it("refuses a URL with credentials when saving", () => {
    const { configSchema } = getChannel("webhook")!;
    expect(configSchema.safeParse({ url: "https://example.com/x" }).success).toBe(true);
    const res = configSchema.safeParse({ url: "https://user:s3cret@example.com/x" });
    expect(res.success).toBe(false);
    expect(res.error!.message).not.toContain("s3cret");
  });
});
