import { createServer, type IncomingHttpHeaders, type Server } from "http";
import type { AddressInfo } from "net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { postAtMostOnce } from "@/channels/at-most-once";
import { PermanentChannelError } from "@/channels/errors";
import { fetchWithTimeout } from "@/channels/fetch";

type Seen = { method?: string; url?: string; body: string; headers: IncomingHttpHeaders };

const seen: Seen[] = [];
// path -> [status, Location]; every other path answers 200
let redirects: Record<string, [number, string?]> = {};
let servers: Server[] = [];
let a: string;
let b: string;

async function listen(): Promise<string> {
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    seen.push({ method: req.method, url: req.url, body, headers: req.headers });
    const [status, location] = redirects[req.url ?? ""] ?? [200];
    res.writeHead(status, location ? { Location: location } : {}).end("ok");
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

beforeAll(async () => {
  a = await listen();
  b = await listen();
});

afterAll(() => {
  for (const server of servers) server.close();
  servers = [];
});

beforeEach(() => {
  seen.length = 0;
  redirects = {};
});

const init = (method = "POST"): RequestInit => ({
  method,
  headers: { Authorization: "Bearer t", Cookie: "c=1", "X-Custom": "x" },
  body: "hello",
});

const caught = (p: Promise<unknown>) => p.then(() => undefined, (err: unknown) => err);

describe("fetchWithTimeout redirects", () => {
  it.each([
    [301, "POST"],
    [302, "POST"],
    [303, "POST"],
    [303, "PUT"],
  ])("fails permanently on %i for %s without calling the new URL", async (status, method) => {
    redirects = { "/a": [status, "/a/secret-path?token=s3cret"] };
    const err = await caught(fetchWithTimeout(`${a}/a`, init(method)));
    expect(err).toBeInstanceOf(PermanentChannelError);
    expect((err as Error).message).toContain("final URL");
    expect((err as Error).message).toContain(a);
    expect((err as Error).message).not.toContain("secret-path");
    expect((err as Error).message).not.toContain("s3cret");
    expect(seen).toHaveLength(1);
  });

  it("never shows credentials of the redirect target", async () => {
    redirects = { "/a": [302, "https://user:s3cret@example.com/x"], "/b": [307, "https://user:s3cret@example.com/x"] };
    for (const path of ["/a", "/b"]) {
      const err = await caught(fetchWithTimeout(`${a}${path}`, init()));
      expect(err).toBeInstanceOf(PermanentChannelError);
      expect((err as Error).message).toContain("https://example.com");
      expect((err as Error).message).not.toMatch(/user|s3cret/);
    }
  });

  it("fails permanently on a 302 without Location", async () => {
    redirects = { "/a": [302] };
    expect(await caught(fetchWithTimeout(`${a}/a`, init()))).toBeInstanceOf(PermanentChannelError);
  });

  // fetch keeps a PUT on 301/302 as well: only POST becomes a GET there.
  it.each([301, 302, 307, 308])("follows %i for PUT with method, body and headers", async (status) => {
    // Node writes headers as latin1: these are the UTF-8 bytes of "/ü", as real servers send them.
    redirects = { "/a": [status, Buffer.from("/ü").toString("latin1")] };
    const res = await fetchWithTimeout(`${a}/a`, init("PUT"));
    expect(res.status).toBe(200);
    expect(seen).toHaveLength(2);
    expect(seen[1]).toMatchObject({ method: "PUT", url: "/%C3%BC", body: "hello" });
    expect(seen[1].headers).toMatchObject({ authorization: "Bearer t", "x-custom": "x" });
  });

  it("drops Authorization and Cookie on a cross-origin 307, also when it leads back", async () => {
    redirects = { "/a": [307, `${b}/b`], "/b": [307, `${a}/c`] };
    await fetchWithTimeout(`${a}/a`, init());
    expect(seen.map((s) => s.url)).toEqual(["/a", "/b", "/c"]);
    for (const { body, headers } of seen.slice(1)) {
      expect(body).toBe("hello");
      expect(headers.authorization).toBeUndefined();
      expect(headers.cookie).toBeUndefined();
      expect(headers["x-custom"]).toBe("x");
    }
    expect(seen[1].headers.host).toBe(new URL(b).host);
  });

  it("detects a 302 behind a 307", async () => {
    redirects = { "/a": [307, "/b"], "/b": [302, "/c"] };
    expect(await caught(fetchWithTimeout(`${a}/a`, init()))).toBeInstanceOf(PermanentChannelError);
    expect(seen.map((s) => s.url)).toEqual(["/a", "/b"]);
  });

  it("resends a form body with its content type", async () => {
    redirects = { "/a": [307, "/b"] };
    await fetchWithTimeout(`${a}/a`, { method: "POST", body: new URLSearchParams({ x: "1" }) });
    expect(seen[1].body).toBe("x=1");
    expect(seen[1].headers["content-type"]).toContain("application/x-www-form-urlencoded");
  });

  it("stops after 20 redirects and refuses non-HTTP targets", async () => {
    redirects = { "/a": [307, "/a"], "/d": [307, "data:text/plain,ok"] };
    expect(await caught(fetchWithTimeout(`${a}/a`, init()))).toBeInstanceOf(PermanentChannelError);
    expect(seen).toHaveLength(21);
    expect(await caught(fetchWithTimeout(`${a}/d`, init()))).toBeInstanceOf(PermanentChannelError);
  });

  it("still follows every redirect for GET", async () => {
    redirects = { "/a": [302, "/b"] };
    expect((await fetchWithTimeout(`${a}/a`)).status).toBe(200);
  });

  it("at-most-once channels reach the final target once and show the redirect error", async () => {
    redirects = { "/a": [307, "/b"], "/c": [302, "/d"] };
    await postAtMostOnce(`${a}/a`, { body: "x" }, "GitHub");
    expect(seen.map((s) => s.url)).toEqual(["/a", "/b"]);
    const err = await caught(postAtMostOnce(`${a}/c`, { body: "x" }, "GitHub"));
    expect(err).toBeInstanceOf(PermanentChannelError);
    expect((err as Error).message).toContain("final URL");
  });
});
