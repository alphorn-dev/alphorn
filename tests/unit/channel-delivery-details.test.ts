import nodemailer from "nodemailer";
import { afterEach, describe, expect, it, vi } from "vitest";
import "@/channels/discord";
import "@/channels/matrix";
import "@/channels/ntfy";
import "@/channels/opsgenie";
import "@/channels/pagerduty";
import "@/channels/sendgrid";
import "@/channels/smtp";
import "@/channels/teams";
import { isPermanentChannelError } from "@/channels/errors";
import { getChannel } from "@/channels/registry";
import type { DeliveryContext, Notification } from "@/channels/types";

vi.stubEnv("BETTER_AUTH_SECRET", "test-secret");
vi.stubEnv("BETTER_AUTH_URL", "https://app.example.com");
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const first: DeliveryContext = { channelId: "c", deliveryId: "d1", trace: ["pub"] };
const note: Notification = { title: "t", message: "m" };

async function request(type: string, config: unknown, notification = note, context = first) {
  const fetchMock = vi.fn().mockImplementation(async () => new Response("{}"));
  vi.stubGlobal("fetch", fetchMock);
  await getChannel(type)!.send(config, notification, context);
  const [url, init] = fetchMock.mock.calls[0];
  return { url: String(url), body: init.body as string };
}

describe("deduplication key", () => {
  const cases: [string, unknown, (r: { url: string; body: string }) => string][] = [
    ["pagerduty", { routingKey: "k", severity: "error" }, (r) => JSON.parse(r.body).dedup_key],
    ["opsgenie", { apiKey: "k", region: "us", priority: "P3" }, (r) => JSON.parse(r.body).alias],
    ["matrix", { homeserverUrl: "https://m.example", accessToken: "t", roomId: "!r:x" }, (r) => r.url.split("/").at(-1)!],
  ];

  it.each(cases)("%s: same for a retry, different otherwise", async (type, config, key) => {
    expect(key(await request(type, config))).toBe("d1");
    expect(key(await request(type, config, note, { ...first, deliveryId: "d2" }))).toBe("d2");
    // Manual resends, failure alerts and test messages have no trace: they must arrive again.
    const manual: DeliveryContext = { channelId: "c", deliveryId: "d1" };
    const keys = [key(await request(type, config, note, manual)), key(await request(type, config, note, manual))];
    expect(new Set([...keys, "d1", undefined]).size).toBe(4);
  });
});

describe("smaller channel issues", () => {
  it("smtp fails permanently when only some recipients were accepted", async () => {
    const sendMail = vi.fn().mockResolvedValue({ accepted: ["a@example.com"], rejected: ["b@example.com"] });
    vi.spyOn(nodemailer, "createTransport").mockReturnValue({ sendMail } as never);
    const err = await getChannel("smtp")!
      .send({ host: "h", port: 587, secure: "auto", from: "f@example.com", to: "a@example.com,b@example.com" }, note, first)
      .then(() => undefined, (e: unknown) => e as Error);
    expect(isPermanentChannelError(err)).toBe(true);
    expect(err!.message).toContain("b@example.com");
    expect(sendMail).toHaveBeenCalledOnce();
  });

  it.each(["discord.com", "discordapp.com", "canary.discord.com", "ptb.discord.com", "ptb.discordapp.com"])("discord accepts %s", (host) => {
    const parsed = getChannel("discord")!.configSchema.parse({ webhookUrl: `https://${host}/api/webhooks/1/abc` });
    expect(parsed).toEqual({ webhookUrl: "https://discord.com/api/webhooks/1/abc" });
  });

  it.each(["evildiscord.com", "discord.com.evil.example", "x.discord.com"])("discord refuses %s", (host) => {
    expect(getChannel("discord")!.configSchema.safeParse({ webhookUrl: `https://${host}/api/webhooks/1/abc` }).success).toBe(false);
  });

  it("ntfy cuts at 4096 bytes without splitting a character", async () => {
    const config = { serverUrl: "https://ntfy.sh", topic: "t" };
    const { body } = await request("ntfy", config, { title: null, message: "a" + "🚨".repeat(2000) });
    expect(Buffer.byteLength(body)).toBeLessThanOrEqual(4096);
    expect(body).toMatch(/^a(🚨)+…$/u);
    expect((await request("ntfy", config, { title: null, message: "a".repeat(4096) })).body).toHaveLength(4096);
  });

  it("teams wraps the title", async () => {
    const { body } = await request("teams", { webhookUrl: "https://t.example" });
    expect(JSON.parse(body).attachments[0].content.body[0]).toMatchObject({ text: "t", wrap: true });
  });

  it("sendgrid ignores empty recipients", async () => {
    const { body } = await request("sendgrid", { apiKey: "k", from: "f@example.com", to: "a@example.com, b@example.com, " });
    expect(JSON.parse(body).personalizations[0].to).toEqual([{ email: "a@example.com" }, { email: "b@example.com" }]);
  });
});
