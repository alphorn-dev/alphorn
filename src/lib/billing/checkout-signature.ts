import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto";

// Paddle checkout customData is set by the browser, so the webhook only trusts
// its organizationId when it carries this server-issued signature.
function getKey(): Buffer {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret) {
    throw new Error("BETTER_AUTH_SECRET is required for checkout signing");
  }
  const ikm = Buffer.from(secret, "utf8");
  const info = Buffer.from("alphorn.billing-checkout.v1", "utf8");
  return Buffer.from(hkdfSync("sha256", ikm, Buffer.alloc(0), info, 32));
}

export function signOrganizationId(organizationId: string): string {
  return createHmac("sha256", getKey()).update(organizationId).digest("base64url");
}

export function verifyOrganizationSignature(organizationId: string, signature: unknown): boolean {
  if (typeof signature !== "string") return false;
  const a = Buffer.from(signature);
  const b = Buffer.from(signOrganizationId(organizationId));
  return a.length === b.length && timingSafeEqual(a, b);
}
