import { beforeEach, describe, expect, it } from "vitest";
import { signCheckout, verifyCheckoutSignature } from "@/lib/billing/checkout-signature";

beforeEach(() => {
  process.env.BETTER_AUTH_SECRET = "test-secret-for-checkout-signing";
});

describe("checkout signature", () => {
  it("verifies a signature issued for the same org and customer", () => {
    expect(verifyCheckoutSignature("org_a", "ctm_a", signCheckout("org_a", "ctm_a"))).toBe(true);
  });

  it("rejects a signature issued for another org or another customer", () => {
    expect(verifyCheckoutSignature("org_victim", "ctm_a", signCheckout("org_attacker", "ctm_a"))).toBe(false);
    expect(verifyCheckoutSignature("org_a", "ctm_victim", signCheckout("org_a", "ctm_a"))).toBe(false);
  });

  it("rejects a missing, malformed or truncated signature", () => {
    const sig = signCheckout("org_a", "ctm_a");
    expect(verifyCheckoutSignature("org_a", "ctm_a", undefined)).toBe(false);
    expect(verifyCheckoutSignature("org_a", "ctm_a", 123)).toBe(false);
    expect(verifyCheckoutSignature("org_a", "ctm_a", "")).toBe(false);
    expect(verifyCheckoutSignature("org_a", "ctm_a", sig.slice(0, -1))).toBe(false);
  });

  it("depends on the server secret", () => {
    const sig = signCheckout("org_a", "ctm_a");
    process.env.BETTER_AUTH_SECRET = "another-secret";
    expect(verifyCheckoutSignature("org_a", "ctm_a", sig)).toBe(false);
  });
});
