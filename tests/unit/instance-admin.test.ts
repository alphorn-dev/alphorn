import { afterEach, describe, expect, it, vi } from "vitest";
import { instanceAdminEmails, isInstanceAdmin } from "@/lib/auth/instance-admin";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("instanceAdminEmails", () => {
  it.each<[string, string | undefined, string[]]>([
    ["unset", undefined, []],
    ["empty", "", []],
    ["whitespace only", "   ", []],
    ["only commas", " , ,", []],
    ["one invalid entry poisons the list", "a@example.com,not an address", []],
    ["a user id is not an address", "abc123", []],
    ["two @", "a@b@example.com", []],
    ["single address", "a@example.com", ["a@example.com"]],
    ["comma list with spaces, lowercased", " A@Example.com , b.c+d@example.org ,", ["a@example.com", "b.c+d@example.org"]],
  ])("%s", (_label, value, expected) => {
    vi.stubEnv("INSTANCE_ADMIN_EMAILS", value);
    expect([...instanceAdminEmails()].sort()).toEqual([...expected].sort());
  });
});

describe("isInstanceAdmin", () => {
  it("is true only for listed addresses, whatever their case", () => {
    vi.stubEnv("INSTANCE_ADMIN_EMAILS", "a@example.com,B@example.com");
    expect(isInstanceAdmin({ email: "a@example.com", emailVerified: true })).toBe(true);
    expect(isInstanceAdmin({ email: "b@EXAMPLE.com", emailVerified: true })).toBe(true);
    expect(isInstanceAdmin({ email: "c@example.com", emailVerified: true })).toBe(false);
    expect(isInstanceAdmin({ email: "", emailVerified: true })).toBe(false);
  });

  it("a listed address counts only once it is verified, with or without SMTP", () => {
    vi.stubEnv("INSTANCE_ADMIN_EMAILS", "a@example.com");
    expect(isInstanceAdmin({ email: "a@example.com", emailVerified: false })).toBe(false);
    vi.stubEnv("SMTP_HOST", "smtp.example.com");
    vi.stubEnv("SMTP_PORT", "587");
    vi.stubEnv("SMTP_FROM", "alphorn@example.com");
    expect(isInstanceAdmin({ email: "a@example.com", emailVerified: false })).toBe(false);
  });

  it("is false for everyone when the variable is unset or invalid", () => {
    const user = { email: "a@example.com", emailVerified: true };
    vi.stubEnv("INSTANCE_ADMIN_EMAILS", undefined);
    expect(isInstanceAdmin(user)).toBe(false);
    vi.stubEnv("INSTANCE_ADMIN_EMAILS", "a@example.com,bad entry");
    expect(isInstanceAdmin(user)).toBe(false);
  });
});
