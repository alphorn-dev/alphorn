import { describe, expect, it } from "vitest";
import { microsoft } from "better-auth/social-providers";
import { microsoftEmailVerified } from "@/lib/auth/microsoft-email";

const CONSUMER = "9188040d-6c67-4c5b-b112-36a304b66dad";
const WORK = "11111111-2222-3333-4444-555555555555";

// Through Better Auth's own provider, so the test fails if it stops honouring the mapping.
async function emailVerified(claims: Record<string, unknown>) {
  const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
  const idToken = `${b64({ alg: "none" })}.${b64({ oid: "oid-1", email: "alice@example.com", ...claims })}.sig`;
  const provider = microsoft({
    clientId: "id",
    clientSecret: "secret",
    mapProfileToUser: (profile) => ({ emailVerified: microsoftEmailVerified(profile) }),
  });
  return (await provider.getUserInfo({ idToken }))?.user.emailVerified;
}

describe("Microsoft email verification", () => {
  it("trusts a work account only with xms_edov", async () => {
    expect(await emailVerified({ tid: WORK, xms_edov: true })).toBe(true);
    expect(await emailVerified({ tid: WORK, xms_edov: "true" })).toBe(true);
    expect(await emailVerified({ tid: WORK })).toBe(false);
    expect(await emailVerified({ tid: WORK, xms_edov: false })).toBe(false);
    expect(await emailVerified({ tid: WORK, xms_edov: "false" })).toBe(false);
    expect(await emailVerified({})).toBe(false);
  });

  it("trusts a personal account unless xms_edov says otherwise", async () => {
    expect(await emailVerified({ tid: CONSUMER })).toBe(true);
    expect(await emailVerified({ tid: CONSUMER, xms_edov: true })).toBe(true);
    expect(await emailVerified({ tid: CONSUMER, xms_edov: false })).toBe(false);
  });

  it("decides alone: other claims in the token cannot make the email verified", async () => {
    expect(await emailVerified({ tid: WORK, email_verified: true })).toBe(false);
    expect(await emailVerified({ tid: WORK, verified_primary_email: ["alice@example.com"] })).toBe(false);
    expect(await emailVerified({ tid: WORK, xms_edov: false, email_verified: true })).toBe(false);
  });
});
