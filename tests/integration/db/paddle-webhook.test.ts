import { createHmac } from "crypto";
import { nanoid } from "nanoid";
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { signCheckout } from "@/lib/billing/checkout-signature";
import { effectivePlan } from "@/lib/billing/subscription";

// Real signature verification and event parsing: the events are signed here
// exactly like Paddle signs them. Env must be set before the route (and
// paddleEnv's cache) is first imported.
const SECRET = "pdl_test_webhook_secret";
const PRO_PRICE = "pri_test_pro";
process.env.PADDLE_API_KEY = "pdl_test_api_key";
process.env.PADDLE_WEBHOOK_SECRET = SECRET;
process.env.PADDLE_PRICE_ID_PRO = PRO_PRICE;
process.env.PADDLE_PRICE_ID_BUSINESS = "pri_test_business";
process.env.PADDLE_PRICE_ID_MESSAGE_PACK = "pri_test_pack";
process.env.NEXT_PUBLIC_PADDLE_CLIENT_TOKEN = "test_client_token";
process.env.BETTER_AUTH_SECRET ??= "test-secret-for-paddle-webhook";

let orgId: string;

beforeEach(async () => {
  orgId = `org_${nanoid(10)}`;
  // The Subscription row (plan free) is created by a DB trigger.
  await prisma.organization.create({ data: { id: orgId, name: "Paddle test org" } });
});

function subscriptionEvent(
  eventType: string,
  opts: {
    id?: string;
    priceId?: string;
    status?: string;
    updatedAt?: string;
    customerId?: string;
    customData?: object | null;
    period?: { starts_at: string; ends_at: string } | null;
  } = {},
) {
  const now = new Date().toISOString();
  return {
    event_id: `evt_${nanoid(10)}`,
    notification_id: `ntf_${nanoid(10)}`,
    event_type: eventType,
    occurred_at: now,
    data: {
      id: opts.id ?? "sub_test",
      status: opts.status ?? "active",
      customer_id: opts.customerId ?? "ctm_test",
      address_id: "add_test",
      currency_code: "EUR",
      created_at: now,
      updated_at: opts.updatedAt ?? now,
      collection_mode: "automatic",
      billing_cycle: { interval: "month", frequency: 1 },
      current_billing_period:
        opts.period === undefined
          ? { starts_at: now, ends_at: new Date(Date.now() + 30 * 86_400_000).toISOString() }
          : opts.period,
      items: [
        {
          status: "active",
          quantity: 1,
          recurring: true,
          created_at: now,
          updated_at: now,
          price: {
            id: opts.priceId ?? PRO_PRICE,
            product_id: "pro_test",
            description: "Plan",
            tax_mode: "account_setting",
          },
        },
      ],
      custom_data:
        opts.customData === undefined ? signedCustomData(orgId, opts.customerId) : opts.customData,
    },
  };
}

// customData as the billing page hands it to Paddle checkout.
function signedCustomData(organizationId: string, customerId = "ctm_test") {
  return { organizationId, organizationSignature: signCheckout(organizationId, customerId) };
}

function packTransactionEvent(opts: { customerId: string; customData: object | null }) {
  const now = new Date().toISOString();
  return {
    event_id: `evt_${nanoid(10)}`,
    notification_id: `ntf_${nanoid(10)}`,
    event_type: "transaction.completed",
    occurred_at: now,
    data: {
      id: `txn_${nanoid(10)}`,
      status: "completed",
      customer_id: opts.customerId,
      currency_code: "EUR",
      origin: "web",
      collection_mode: "automatic",
      items: [
        {
          quantity: 1,
          price: {
            id: "pri_test_pack",
            product_id: "pro_pack",
            description: "Message pack",
            tax_mode: "account_setting",
            unit_price: { amount: "500", currency_code: "EUR" },
            quantity: { minimum: 1, maximum: 10 },
            status: "active",
          },
        },
      ],
      payments: [],
      custom_data: opts.customData,
      created_at: now,
      updated_at: now,
    },
  };
}

async function deliver(event: object) {
  const body = JSON.stringify(event);
  const ts = Math.floor(Date.now() / 1000);
  const h1 = createHmac("sha256", SECRET).update(`${ts}:${body}`).digest("hex");
  const { POST } = await import("@/app/api/paddle/webhook/route");
  return POST(
    new Request("https://app.test/api/paddle/webhook", {
      method: "POST",
      headers: { "paddle-signature": `ts=${ts};h1=${h1}` },
      body,
    }),
  );
}

const subscription = () => prisma.subscription.findUniqueOrThrow({ where: { organizationId: orgId } });

describe("Paddle webhook", () => {
  it("applies Paddle's retry of an event whose first attempt failed", async () => {
    // No customData and no stored link yet: the first attempt asks for a retry.
    const event = subscriptionEvent("subscription.created", { customData: null });
    expect((await deliver(event)).status).toBe(503);

    // The checkout flow has stored the link by the time Paddle retries.
    await prisma.subscription.update({
      where: { organizationId: orgId },
      data: { paddleSubscriptionId: "sub_test" },
    });
    expect((await deliver(event)).status).toBe(200);
    expect((await subscription()).plan).toBe("pro");

    // A third delivery of the same event is a duplicate and changes nothing.
    expect((await deliver(event)).status).toBe(200);
    expect(await prisma.paddleEvent.count({ where: { id: event.event_id } })).toBe(1);
  });

  it("leaves a manual enterprise plan alone, but takes over once that plan has ended", async () => {
    await prisma.subscription.update({ where: { organizationId: orgId }, data: { plan: "enterprise" } });
    await deliver(subscriptionEvent("subscription.created"));
    expect((await subscription()).plan).toBe("enterprise");

    // Ended, the hourly job has not written "free" yet: the purchase must not be dropped.
    await prisma.subscription.update({
      where: { organizationId: orgId },
      data: { manualPlanExpiresAt: new Date(Date.now() - 1000) },
    });
    await deliver(subscriptionEvent("subscription.created"));
    expect(await subscription()).toMatchObject({ plan: "pro", paddleSubscriptionId: "sub_test" });
  });

  it("refuses a subscription without a known plan price instead of downgrading to free", async () => {
    await deliver(subscriptionEvent("subscription.created"));
    expect((await subscription()).plan).toBe("pro");

    const res = await deliver(
      subscriptionEvent("subscription.updated", {
        priceId: "pri_unknown",
        updatedAt: new Date(Date.now() + 1000).toISOString(),
      }),
    );
    expect(res.status).toBe(200);
    expect((await subscription()).plan).toBe("pro");
  });

  it("disables resources over the free limit when paused, but not while past_due", async () => {
    await deliver(subscriptionEvent("subscription.created"));
    await prisma.webhook.createMany({
      data: Array.from({ length: 5 }, (_, i) => ({
        id: `wh_${nanoid(10)}`,
        name: `Webhook ${i}`,
        apiKeyHash: `hash_${nanoid(20)}`,
        apiKeyPrefix: "alp_test",
        publicId: nanoid(12),
        organizationId: orgId,
      })),
    });
    const enabledWebhooks = () =>
      prisma.webhook.count({ where: { organizationId: orgId, enabled: true } });

    await deliver(
      subscriptionEvent("subscription.past_due", {
        status: "past_due",
        updatedAt: new Date(Date.now() + 1000).toISOString(),
      }),
    );
    expect(await enabledWebhooks()).toBe(5);

    await deliver(
      subscriptionEvent("subscription.paused", {
        status: "paused",
        updatedAt: new Date(Date.now() + 2000).toISOString(),
      }),
    );
    expect(await enabledWebhooks()).toBe(3); // free plan limit
  });

  it("ignores events from a second subscription while the first is still live", async () => {
    await deliver(subscriptionEvent("subscription.created"));
    const later = (ms: number) => new Date(Date.now() + ms).toISOString();

    await deliver(
      subscriptionEvent("subscription.created", { id: "sub_second", priceId: "pri_test_business", updatedAt: later(1000) }),
    );
    await deliver(
      subscriptionEvent("subscription.canceled", { id: "sub_second", status: "canceled", updatedAt: later(2000) }),
    );

    const sub = await subscription();
    expect(sub.paddleSubscriptionId).toBe("sub_test");
    expect(sub.plan).toBe("pro");
    expect(sub.status).toBe("active");
  });

  it("accepts a new subscription once the previous one has ended", async () => {
    await deliver(subscriptionEvent("subscription.created"));
    await prisma.subscription.update({
      where: { organizationId: orgId },
      data: { status: "cancelled", currentPeriodEnd: new Date(Date.now() - 1000) },
    });

    await deliver(
      subscriptionEvent("subscription.created", {
        id: "sub_second",
        priceId: "pri_test_business",
        updatedAt: new Date(Date.now() + 1000).toISOString(),
      }),
    );

    const sub = await subscription();
    expect(sub.paddleSubscriptionId).toBe("sub_second");
    expect(sub.plan).toBe("business");
  });

  it("accepts a signed first bind to an unbound org", async () => {
    expect((await deliver(subscriptionEvent("subscription.created"))).status).toBe(200);
    const sub = await subscription();
    expect(sub.paddleCustomerId).toBe("ctm_test");
    expect(sub.plan).toBe("pro");
  });

  it("refuses an unsigned first bind to an unbound org", async () => {
    const event = subscriptionEvent("subscription.created", { customData: { organizationId: orgId } });
    expect((await deliver(event)).status).toBe(200);
    const sub = await subscription();
    expect(sub.paddleCustomerId).toBeNull();
    expect(sub.plan).toBe("free");
    expect((await prisma.paddleEvent.findUniqueOrThrow({ where: { id: event.event_id } })).error).toMatch(/unverified/);
  });

  it("refuses a forged org id carrying a signature for another org", async () => {
    const attackerOrg = `org_${nanoid(10)}`;
    const forged = { organizationId: orgId, organizationSignature: signCheckout(attackerOrg, "ctm_test") };
    expect((await deliver(subscriptionEvent("subscription.created", { customData: forged }))).status).toBe(200);
    expect((await subscription()).paddleCustomerId).toBeNull();
  });

  it("accepts an unsigned event for an org already bound to the event's customer", async () => {
    await prisma.subscription.update({
      where: { organizationId: orgId },
      data: { paddleCustomerId: "ctm_test" },
    });
    const event = subscriptionEvent("subscription.created", { customData: { organizationId: orgId } });
    expect((await deliver(event)).status).toBe(200);
    expect((await subscription()).plan).toBe("pro");
  });

  it("credits message packs only to a verified or bound org", async () => {
    await deliver(subscriptionEvent("subscription.created"));
    const packs = async () => (await subscription()).purchasedPacks;

    // Forged org id from a different customer, no signature: refused.
    await deliver(packTransactionEvent({ customerId: "ctm_other", customData: { organizationId: orgId } }));
    expect(await packs()).toBe(0);

    // Signature for another org: refused.
    await deliver(
      packTransactionEvent({
        customerId: "ctm_other",
        customData: { organizationId: orgId, organizationSignature: signCheckout("org_other", "ctm_other") },
      }),
    );
    expect(await packs()).toBe(0);

    // Unsigned but bound to this customer, then signed: both credited.
    await deliver(packTransactionEvent({ customerId: "ctm_test", customData: { organizationId: orgId } }));
    await deliver(packTransactionEvent({ customerId: "ctm_other", customData: signedCustomData(orgId, "ctm_other") }));
    expect(await packs()).toBe(2);
  });

  const later = (ms: number) => new Date(Date.now() + ms).toISOString();
  async function secondOrg() {
    const id = `org_${nanoid(10)}`;
    await prisma.organization.create({ data: { id, name: "Second project" } });
    const sub = () => prisma.subscription.findUniqueOrThrow({ where: { organizationId: id } });
    return { id, sub };
  }

  it("lets one Paddle customer pay for several projects", async () => {
    const second = await secondOrg();
    await deliver(subscriptionEvent("subscription.created"));
    await deliver(
      subscriptionEvent("subscription.created", {
        id: "sub_b",
        priceId: "pri_test_business",
        customData: signedCustomData(second.id),
      }),
    );
    expect(await subscription()).toMatchObject({ plan: "pro", paddleSubscriptionId: "sub_test", paddleCustomerId: "ctm_test" });
    expect(await second.sub()).toMatchObject({ plan: "business", paddleSubscriptionId: "sub_b", paddleCustomerId: "ctm_test" });

    // Without customData the subscription id still finds the right one; the customer alone does not.
    await deliver(subscriptionEvent("subscription.paused", { id: "sub_b", status: "paused", customData: null, updatedAt: later(1000) }));
    expect((await second.sub()).status).toBe("paused");
    expect((await subscription()).status).toBe("active");
    expect((await deliver(packTransactionEvent({ customerId: "ctm_test", customData: null }))).status).toBe(503);
  });

  it("refuses a checkout completed with another customer than the one it was signed for", async () => {
    const event = subscriptionEvent("subscription.created", {
      customerId: "ctm_victim",
      customData: signedCustomData(orgId, "ctm_attacker"),
    });
    expect((await deliver(event)).status).toBe(200);
    expect(await subscription()).toMatchObject({ plan: "free", paddleCustomerId: null });
  });

  it("ends the plan at once on an immediate cancellation and accepts a new subscription", async () => {
    await deliver(subscriptionEvent("subscription.created"));
    await deliver(subscriptionEvent("subscription.canceled", { status: "canceled", period: null, updatedAt: later(1000) }));
    expect(effectivePlan(await subscription())).toBe("free");

    await deliver(
      subscriptionEvent("subscription.created", { id: "sub_second", priceId: "pri_test_business", updatedAt: later(2000) }),
    );
    expect(await subscription()).toMatchObject({ plan: "business", status: "active", paddleSubscriptionId: "sub_second" });
  });

  it("does not carry packs over to a new subscription", async () => {
    await deliver(subscriptionEvent("subscription.created"));
    await prisma.subscription.update({ where: { organizationId: orgId }, data: { purchasedPacks: 3 } });
    // Paddle reports an ended subscription without a period.
    await deliver(subscriptionEvent("subscription.updated", { status: "canceled", period: null, updatedAt: later(500) }));
    await deliver(subscriptionEvent("subscription.canceled", { status: "canceled", period: null, updatedAt: later(1000) }));
    await deliver(subscriptionEvent("subscription.created", { id: "sub_second", updatedAt: later(2000) }));
    expect(await subscription()).toMatchObject({ paddleSubscriptionId: "sub_second", purchasedPacks: 0 });
  });

  it.each(["subscription.canceled", "subscription.updated"])("a late %s of a released subscription leaves a manual plan alone", async (type) => {
    await deliver(subscriptionEvent("subscription.created"));
    await prisma.subscription.update({
      where: { organizationId: orgId },
      data: { plan: "business", status: "active", paddleSubscriptionId: null, paddleUpdatedAt: null, currentPeriodStart: null, currentPeriodEnd: null },
    });
    await deliver(subscriptionEvent(type, { status: "canceled", period: null, updatedAt: later(1000) }));
    expect(await subscription()).toMatchObject({ plan: "business", status: "active", paddleSubscriptionId: null });
  });

  it("keeps a pack that was bought before the renewal event arrived", async () => {
    const day = 86_400_000;
    const oldPeriod = { starts_at: later(-30 * day), ends_at: later(-60_000) };
    await deliver(subscriptionEvent("subscription.created", { period: oldPeriod, updatedAt: later(-30 * day) }));
    await prisma.subscription.update({ where: { organizationId: orgId }, data: { purchasedPacks: 5 } });

    await deliver(packTransactionEvent({ customerId: "ctm_test", customData: signedCustomData(orgId) }));
    await deliver(packTransactionEvent({ customerId: "ctm_test", customData: signedCustomData(orgId) }));
    // The packs of the ended period are gone, both new ones count.
    expect((await subscription()).purchasedPacks).toBe(2);

    const renewed = { starts_at: oldPeriod.ends_at, ends_at: later(30 * day) };
    await deliver(subscriptionEvent("subscription.updated", { period: renewed }));
    expect((await subscription()).purchasedPacks).toBe(2);

    // The next renewal resets them as usual.
    await deliver(
      subscriptionEvent("subscription.updated", {
        period: { starts_at: renewed.ends_at, ends_at: later(60 * day) },
        updatedAt: later(30 * day),
      }),
    );
    expect((await subscription()).purchasedPacks).toBe(0);
  });

  it("a stray status event does not touch a manual enterprise plan", async () => {
    await prisma.subscription.update({ where: { organizationId: orgId }, data: { plan: "enterprise" } });
    await deliver(subscriptionEvent("subscription.canceled", { status: "canceled", period: null }));
    expect(await subscription()).toMatchObject({ plan: "enterprise", status: "active" });
  });
});
