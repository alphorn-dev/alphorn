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

  it("the link of an email change needs a session of that user", async () => {
    const body = { email: "victim@example.com", password: PASSWORD };
    await auth.api.signUpEmail({ body: { ...body, name: "V" } });
    const { id } = await prisma.user.update({ where: { email: body.email }, data: { emailVerified: true } });
    const signIn = async () => {
      const { headers } = await auth.api.signInEmail({ body, returnHeaders: true });
      return new Headers({ cookie: headers.getSetCookie().map((c) => c.split(";")[0]).join("; ") });
    };
    const [other, own] = [await signIn(), await signIn()];

    state.headers = other;
    state.sent = [];
    await requestEmailChange(PASSWORD, "attacker@example.com");
    await vi.waitFor(() => expect(state.sent).toHaveLength(1));
    const url = new URL(/href="([^"]+)"/.exec(state.sent[0].html)![1].replaceAll("&amp;", "&"));

    // A new password signs the requesting session out; its link must not work any more.
    await auth.api.changePassword({ headers: own, body: { currentPassword: PASSWORD, newPassword: "another-horse-battery-2" } });
    // Not even when the user opens it while signed in.
    for (const headers of [new Headers(), other, own]) {
      const res = await auth.handler(new Request(url, { headers }));
      expect([res.status, res.headers.get("location")]).toEqual([302, "/sign-in?error=email_change_signed_out"]);
    }
    const email = async () => (await prisma.user.findUniqueOrThrow({ where: { id } })).email;
    expect(await email()).toBe(body.email);

    // The user's own request works, from another device of theirs too.
    state.headers = own;
    state.sent = [];
    await requestEmailChange("another-horse-battery-2", "New-Address@example.com");
    await vi.waitFor(() => expect(state.sent).toHaveLength(1));
    const ownUrl = new URL(/href="([^"]+)"/.exec(state.sent[0].html)![1].replaceAll("&amp;", "&"));
    body.password = "another-horse-battery-2";
    await auth.handler(new Request(ownUrl, { headers: await signIn() }));
    expect(await email()).toBe("new-address@example.com");
  });
});
