import nodemailer from "nodemailer";
import { afterEach, describe, expect, it, vi } from "vitest";
import "@/channels/matrix";
import "@/channels/smtp";
import { isPermanentChannelError } from "@/channels/errors";
import { getChannel } from "@/channels/registry";

const ctx = { channelId: "c", deliveryId: "d", trace: [] };
const smtpConfig = {
  host: "smtp.example.com",
  port: 587,
  secure: "auto",
  username: "u",
  password: "p",
  from: "a@example.com",
  to: "b@example.com",
};

function stubMail(sendMail: ReturnType<typeof vi.fn>) {
  vi.spyOn(nodemailer, "createTransport").mockReturnValue({ sendMail } as never);
  return sendMail;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("smtp error classification", () => {
  it.each([
    ["EENVELOPE", 450, false],
    ["EENVELOPE", 451, false],
    ["EAUTH", 454, false],
    ["EAUTH", 535, true],
    ["EENVELOPE", 550, true],
    ["EMESSAGE", 554, true],
    ["EAUTH", undefined, true],
    ["EENVELOPE", undefined, true],
    ["ETIMEDOUT", undefined, false],
  ])("%s with response %s: permanent = %s", async (code, responseCode, permanent) => {
    stubMail(vi.fn().mockRejectedValue(Object.assign(new Error("rejected"), { code, responseCode })));
    const err = await getChannel("smtp")!
      .send(smtpConfig, { title: "t", message: "m" }, ctx)
      .then(() => undefined, (e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(isPermanentChannelError(err)).toBe(permanent);
  });
});

describe("line breaks in HTML content", () => {
  const message = "one\ntwo <b>\r\n\r\nthree";
  const html = "one<br>two &lt;b&gt;<br><br>three";

  it("smtp", async () => {
    const sendMail = stubMail(vi.fn().mockResolvedValue({}));
    await getChannel("smtp")!.send(smtpConfig, { title: "t", message }, ctx);
    await getChannel("smtp")!.send(smtpConfig, { title: null, message }, ctx);
    expect(sendMail.mock.calls[0][0]).toMatchObject({ text: message, html: `<h2>t</h2><p>${html}</p>` });
    expect(sendMail.mock.calls[1][0].html).toBe(`<p>${html}</p>`);
  });

  it("matrix", async () => {
    vi.stubEnv("BETTER_AUTH_SECRET", "test-secret");
    const fetchMock = vi.fn().mockImplementation(async () => new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);
    const config = { homeserverUrl: "https://matrix.example.com", accessToken: "t", roomId: "!r:x" };
    await getChannel("matrix")!.send(config, { title: "t", message }, ctx);
    await getChannel("matrix")!.send(config, { title: null, message }, ctx);
    const sent = fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body).formatted_body);
    expect(sent).toEqual([`<b>t</b><br>${html}`, html]);
  });
});
