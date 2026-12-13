import nodemailer from "nodemailer";
import { afterEach, describe, expect, it, vi } from "vitest";

const base = { SMTP_HOST: "192.168.1.21", SMTP_PORT: "1025", SMTP_FROM: "Alphorn <noreply@example.com>" };

async function loadMailer(env: Record<string, string>) {
  vi.resetModules();
  vi.unstubAllEnvs();
  const all = { SMTP_HOST: "", SMTP_PORT: "", SMTP_USER: "", SMTP_PASS: "", SMTP_FROM: "", ...env };
  for (const [key, value] of Object.entries(all)) vi.stubEnv(key, value);
  return import("@/lib/email/mailer");
}

// No SMTP connection: the host is not reachable in CI and the connect timeout is 15 s.
const transport = { sendMail: async () => ({ messageId: "<id>" }) } as unknown as ReturnType<typeof nodemailer.createTransport>;

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("system mailer", () => {
  it("sends without auth and without required TLS to a local mail catcher", async () => {
    const mailer = await loadMailer(base);
    expect(mailer.isMailerConfigured()).toBe(true);

    const spy = vi.spyOn(nodemailer, "createTransport").mockReturnValue(transport);
    await mailer.sendMail("a@example.com", "s", "h").catch(() => {});
    expect(spy.mock.calls[0][0]).toMatchObject({ requireTLS: false, auth: undefined });
  });

  it("requires TLS when credentials are set", async () => {
    const mailer = await loadMailer({ ...base, SMTP_USER: "u", SMTP_PASS: "p" });
    const spy = vi.spyOn(nodemailer, "createTransport").mockReturnValue(transport);
    await mailer.sendMail("a@example.com", "s", "h").catch(() => {});
    expect(spy.mock.calls[0][0]).toMatchObject({ requireTLS: true, auth: { user: "u", pass: "p" } });
  });

  it("is not configured with only one of user and password", async () => {
    expect((await loadMailer({ ...base, SMTP_USER: "u" })).isMailerConfigured()).toBe(false);
    expect((await loadMailer({ ...base, SMTP_PASS: "p" })).isMailerConfigured()).toBe(false);
  });
});
