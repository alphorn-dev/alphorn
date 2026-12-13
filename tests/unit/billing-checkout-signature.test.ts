import { beforeEach, describe, expect, it } from "vitest";
import {
  signOrganizationId,
  verifyOrganizationSignature,
} from "@/lib/billing/checkout-signature";

beforeEach(() => {
  process.env.BETTER_AUTH_SECRET = "test-secret-for-checkout-signing";
});

describe("checkout organization signature", () => {
  it("verifies a signature issued for the same org", () => {
    expect(verifyOrganizationSignature("org_a", signOrganizationId("org_a"))).toBe(true);
  });

  it("rejects a signature issued for another org", () => {
    expect(verifyOrganizationSignature("org_victim", signOrganizationId("org_attacker"))).toBe(false);
  });

  it("rejects a missing, malformed or truncated signature", () => {
    const sig = signOrganizationId("org_a");
    expect(verifyOrganizationSignature("org_a", undefined)).toBe(false);
    expect(verifyOrganizationSignature("org_a", 123)).toBe(false);
    expect(verifyOrganizationSignature("org_a", "")).toBe(false);
    expect(verifyOrganizationSignature("org_a", sig.slice(0, -1))).toBe(false);
  });

  it("depends on the server secret", () => {
    const sig = signOrganizationId("org_a");
    process.env.BETTER_AUTH_SECRET = "another-secret";
    expect(verifyOrganizationSignature("org_a", sig)).toBe(false);
  });
});
