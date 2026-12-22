import { nanoid } from "nanoid";
import { beforeEach, describe, expect, it, vi } from "vitest";

process.env.PADDLE_API_KEY = "pdl_test_api_key";
process.env.PADDLE_WEBHOOK_SECRET = "pdl_test_webhook_secret";
process.env.PADDLE_PRICE_ID_PRO = "pri_test_pro";
process.env.PADDLE_PRICE_ID_BUSINESS = "pri_test_business";
process.env.PADDLE_PRICE_ID_MESSAGE_PACK = "pri_test_pack";
process.env.NEXT_PUBLIC_PADDLE_CLIENT_TOKEN = "test_client_token";
process.env.BETTER_AUTH_SECRET ??= "test-secret-for-billing-customer";

const state = vi.hoisted(() => ({
  orgId: "",
  user: { id: "usr_test", email: "alice@example.com", emailVerified: true },
  paddle: null as unknown,
}));
vi.mock("@/lib/auth/server", () => ({
  requireAdminOrOwner: async () => ({ session: { user: state.user }, orgId: state.orgId }),
}));
vi.mock("@/lib/billing/paddle", () => ({ getPaddle: () => state.paddle, isBillingEnabled: () => true }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));

import { getCustomerPortalUrl, getMessagePackCheckoutData, startPlanChange } from "@/app/(dashboard)/billing/actions";
import { verifyCheckoutSignature } from "@/lib/billing/checkout-signature";
import { isPaddleManaged } from "@/lib/billing/subscription";
import { prisma } from "@/lib/db";

// Paddle at its SDK boundary: one customer per email.
let customers: { id: string; email: string }[];
const paid = (paddleSubscriptionId: string) => ({ plan: "pro", paddleCustomerId: "ctm_alice", paddleSubscriptionId });

async function createOrg() {
  const id = `org_${nanoid(10)}`;
  await prisma.organization.create({ data: { id, name: "Billing test" } });
  return id;
}

beforeEach(async () => {
  state.orgId = await createOrg();
  state.user = { id: "usr_test", email: "alice@example.com", emailVerified: true };
  customers = [];
  state.paddle = {
    customers: {
      list: ({ email }: { email: string[] }) => ({ next: async () => customers.filter((c) => email.includes(c.email)) }),
      create: async ({ email }: { email: string }) => {
        const customer = { id: `ctm_${email.split("@")[0]}`, email };
        customers.push(customer);
        return customer;
      },
      get: async (id: string) => customers.find((c) => c.id === id),
    },
    customerPortalSessions: { create: async () => ({ urls: { general: { overview: "https://portal.test" } } }) },
    subscriptions: { get: async () => ({ id: "sub_a", status: "past_due", scheduledChange: null, items: [] }) },
  };
});

describe("Paddle customer of a checkout", () => {
  it("is the signed-in user's, reused for a second project, and signed", async () => {
    const first = await startPlanChange("pro");
    state.orgId = await createOrg();
    const second = await startPlanChange("pro");

    expect(customers).toHaveLength(1);
    for (const res of [first, second]) {
      if (!res.ok || res.data.kind !== "checkout") throw new Error("expected a checkout");
      const { organizationId, customerId, organizationSignature } = res.data;
      expect(customerId).toBe("ctm_alice");
      expect(verifyCheckoutSignature(organizationId, customerId, organizationSignature)).toBe(true);
    }
  });

  it("ends a subscription Paddle already cancelled, so the new one's events are not refused", async () => {
    await prisma.subscription.update({
      where: { organizationId: state.orgId },
      data: { ...paid("sub_a"), currentPeriodEnd: new Date(Date.now() + 86_400_000) },
    });
    (state.paddle as { subscriptions: unknown }).subscriptions = {
      get: async () => ({ id: "sub_a", status: "canceled", scheduledChange: null, items: [] }),
    };
    expect(await startPlanChange("pro")).toMatchObject({ ok: true, data: { kind: "checkout" } });
    const sub = await prisma.subscription.findUniqueOrThrow({ where: { organizationId: state.orgId } });
    expect(isPaddleManaged(sub)).toBe(false);
  });

  it("needs a verified email address", async () => {
    state.user.emailVerified = false;
    expect(await startPlanChange("pro")).toMatchObject({ ok: false, error: "Verify your email address first" });
    expect(customers).toHaveLength(0);
  });
});

describe("customer portal", () => {
  it("is closed to others once the customer pays for several projects", async () => {
    customers.push({ id: "ctm_alice", email: "alice@example.com" });
    const otherOrg = await createOrg();
    await prisma.subscription.update({ where: { organizationId: state.orgId }, data: paid("sub_a") });

    state.user = { id: "usr_bob", email: "bob@example.com", emailVerified: true };
    expect((await getCustomerPortalUrl()).ok).toBe(true); // only this project

    await prisma.subscription.update({ where: { organizationId: otherOrg }, data: paid("sub_b") });
    expect((await getCustomerPortalUrl()).ok).toBe(false);

    state.user = { id: "usr_alice", email: "alice@example.com", emailVerified: true };
    expect((await getCustomerPortalUrl()).ok).toBe(true);
  });
});

describe("subscriptions that cannot be changed", () => {
  it("a past-due one points to the payment method instead of reporting success", async () => {
    await prisma.subscription.update({ where: { organizationId: state.orgId }, data: { ...paid("sub_a"), status: "past_due" } });
    const res = await startPlanChange("pro");
    expect(res).toMatchObject({ ok: false, error: expect.stringContaining("payment failed") });
  });

  it("a paused one cannot buy a pack", async () => {
    const where = { organizationId: state.orgId };
    await prisma.subscription.update({ where, data: paid("sub_a") });
    expect((await getMessagePackCheckoutData()).ok).toBe(true);
    await prisma.subscription.update({ where, data: { status: "paused" } });
    expect((await getMessagePackCheckoutData()).ok).toBe(false);
  });
});
