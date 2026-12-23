import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    member: { findMany: vi.fn() },
    verification: { upsert: vi.fn() },
    $transaction: vi.fn(),
  },
  authApi: { changeEmail: vi.fn(), verifyPassword: vi.fn() },
  validate: vi.fn(),
  mailer: { configured: true },
}));

vi.mock("@/lib/db", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/auth", () => ({ auth: { api: mocks.authApi }, emailChangeKey: () => "key" }));
vi.mock("@/lib/auth/server", () => ({
  requireSession: vi.fn(async () => ({
    user: { id: "u1", email: "u1@example.com" },
    session: { id: "s1", secondFactorAt: null },
  })),
  currentUserHasPassword: vi.fn(async () => false),
}));
vi.mock("@/lib/auth/second-factor-hooks", () => ({
  factorState: vi.fn(async () => ({})),
  grantPasskeyReauth: vi.fn(),
}));
vi.mock("@/lib/auth/second-factor", () => ({ hasSecondFactor: () => false, REAUTH_MS: 300_000 }));
vi.mock("@/lib/billing/subscription", () => ({ hasLiveSubscription: vi.fn(async () => false) }));
vi.mock("@/lib/rate-limit", () => ({ enforceRateLimit: vi.fn(), RateLimitError: class extends Error {} }));
vi.mock("@/lib/security", () => ({
  requestContext: vi.fn(async () => ({})),
  security: { rateLimited: vi.fn(), loginFailed: vi.fn() },
}));
vi.mock("@/app/(dashboard)/profile/email-change-validation", () => ({ validateEmailChangeRequest: mocks.validate }));
vi.mock("@/lib/email/mailer", () => ({ isMailerConfigured: () => mocks.mailer.configured }));
vi.mock("next/headers", () => ({ headers: vi.fn(async () => new Headers()) }));

import {
  confirmPasswordForPasskey,
  deleteAccount,
  requestEmailChange,
} from "@/app/(dashboard)/profile/actions";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.mailer.configured = true;
});

describe("profile actions", () => {
  it("reject non-string arguments before any auth or database call", async () => {
    const bad = { not: "" } as unknown as string;
    expect(await requestEmailChange(bad, "new@example.com")).toMatchObject({ ok: false });
    expect(await requestEmailChange("pw", "not-an-email")).toEqual({ ok: false, error: "Enter a valid email address" });
    expect(await confirmPasswordForPasskey(bad)).toMatchObject({ ok: false });
    expect(await deleteAccount(bad)).toMatchObject({ ok: false });
    expect(mocks.validate).not.toHaveBeenCalled();
    expect(mocks.authApi.changeEmail).not.toHaveBeenCalled();
    expect(mocks.authApi.verifyPassword).not.toHaveBeenCalled();
    expect(mocks.prisma.member.findMany).not.toHaveBeenCalled();
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });

  it("deleteAccount returns the sole-owner block instead of throwing", async () => {
    mocks.prisma.member.findMany.mockResolvedValueOnce([{ organization: { name: "Acme" } }]);
    expect(await deleteAccount()).toEqual({
      ok: false,
      error: "Transfer ownership of Acme before deleting your account.",
    });
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });

  it("requestEmailChange is refused without a mail server", async () => {
    mocks.mailer.configured = false;
    expect(await requestEmailChange("pw", "new@example.com")).toEqual({
      ok: false,
      error: "Email change is unavailable on this instance.",
    });
    expect(mocks.authApi.changeEmail).not.toHaveBeenCalled();
  });

  // Only an address without an account gets a mail, so neither its duration nor its failure may show.
  it("requestEmailChange answers before the mail is sent, and the same when that fails", async () => {
    mocks.validate.mockResolvedValue({ ok: true });
    mocks.authApi.changeEmail.mockReturnValueOnce(new Promise(() => {}));
    expect(await requestEmailChange("pw", "new@example.com")).toEqual({ ok: true, data: { ok: true } });
    mocks.authApi.changeEmail.mockRejectedValueOnce(new Error("550 mailbox unavailable"));
    expect(await requestEmailChange("pw", "new@example.com")).toEqual({ ok: true, data: { ok: true } });
  });
});
