import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto";

// Paddle checkout customData is set by the browser, so the webhook only trusts
// its organizationId when it carries this server-issued signature. It covers the
// Paddle customer too: a checkout completed with another customer's email must not
// bind that customer (and its billing portal) to the project.
function getKey(): Buffer {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret) {
    throw new Error("BETTER_AUTH_SECRET is required for checkout signing");
  }
  const ikm = Buffer.from(secret, "utf8");
  const info = Buffer.from("alphorn.billing-checkout.v1", "utf8");
  return Buffer.from(hkdfSync("sha256", ikm, Buffer.alloc(0), info, 32));
}

export function signCheckout(organizationId: string, customerId: string): string {
  return createHmac("sha256", getKey()).update(`${organizationId}:${customerId}`).digest("base64url");
}

export function verifyCheckoutSignature(
  organizationId: string,
  customerId: string,
  signature: unknown,
): boolean {
  if (typeof signature !== "string") return false;
  const a = Buffer.from(signature);
  const b = Buffer.from(signCheckout(organizationId, customerId));
  return a.length === b.length && timingSafeEqual(a, b);
}
