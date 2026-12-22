import { describe, expect, it, vi } from "vitest";

// Capture outgoing mail at our mailer boundary. Hoisted: auth reads isMailerConfigured() at import.
const state = vi.hoisted(() => ({ headers: new Headers(), sent: [] as { to: string; html: string }[] }));
vi.mock("@/lib/email/mailer", () => ({
  isMailerConfigured: () => true,
  sendMail: async (to: string, _subject: string, html: string) => void state.sent.push({ to, html }),
}));
vi.mock("next/headers", () => ({ headers: async () => state.headers }));

process.env.BETTER_AUTH_URL ??= "http://localhost:3000";
const { auth } = await import("@/lib/auth");
const { prisma } = await import("@/lib/db");
const { requestEmailChange } = await import("@/app/(dashboard)/profile/actions");

const PASSWORD = "correct-horse-battery-1";

describe("with a mail server", () => {
  it("the verification link signs in and leads back to the invite; an email change reveals no account", async () => {
    await auth.api.signUpEmail({
      body: { email: "new@example.com", password: PASSWORD, name: "N", callbackURL: "/invite/abc" },
    });
    const url = new URL(/href="([^"]+)"/.exec(state.sent[0].html)![1].replaceAll("&amp;", "&"));
    const res = await auth.handler(new Request(url));
    expect([res.status, res.headers.get("location")]).toEqual([302, "/invite/abc"]);
    const cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    expect(cookie).toContain("session_token");

    state.headers = new Headers({ cookie });
    await prisma.user.create({ data: { id: "taken", email: "taken@example.com", name: "T", emailVerified: true } });
    state.sent = [];
    const ok = { ok: true, data: { ok: true } };
    expect(await requestEmailChange(PASSWORD, "taken@example.com")).toEqual(ok);
    expect(await requestEmailChange(PASSWORD, "free@example.com")).toEqual(ok);
    await vi.waitFor(() => expect(state.sent.map((m) => m.to)).toEqual(["free@example.com"]));
  });
});
