import { describe, expect, it, vi } from "vitest";

// Capture outgoing mail at our mailer boundary. Hoisted: auth reads isMailerConfigured() at import.
const mail = vi.hoisted(() => ({ sent: [] as { to: string; subject: string; html: string }[] }));
vi.mock("@/lib/email/mailer", () => ({
  isMailerConfigured: () => true,
  sendMail: async (to: string, subject: string, html: string) => {
    mail.sent.push({ to, subject, html });
  },
}));

import { auth } from "@/lib/auth";

const body = { email: "grace@example.com", password: "Initial-pass-42!", name: "G" };

describe("sign-up with an email that already has an account", () => {
  it("answers like a new sign-up and mails the owner, at most once per hour", async () => {
    const first = await auth.api.signUpEmail({ body });
    mail.sent = [];

    const second = await auth.api.signUpEmail({ body: { ...body, password: "Another-pass-43!" } });
    // Nothing in the answer tells the two apart.
    expect(Object.keys(second).sort()).toEqual(Object.keys(first).sort());
    expect(second.token).toBeNull();

    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0]).toMatchObject({ to: body.email, subject: "You already have an account - Alphorn" });
    expect(mail.sent[0].html).toContain("/sign-in");
    expect(mail.sent[0].html).toContain("/forgot-password");

    await auth.api.signUpEmail({ body });
    expect(mail.sent).toHaveLength(1);
  });
});
