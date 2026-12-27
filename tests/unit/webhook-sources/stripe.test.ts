import { describe, it, expect } from "vitest";
import { stripeSource } from "@/lib/webhook-extract/sources/stripe";

// Shape from https://docs.stripe.com/api/events/object
const stripeEvent = {
  id: "evt_1NG8Du2eZvKYlo2CUI79vXWy",
  object: "event",
  type: "charge.failed",
  created: 1686089970,
  data: { object: { id: "ch_1", object: "charge", amount: 1999, currency: "usd", description: "Order 42" } },
};

describe("stripeSource", () => {
  it("detects Stripe events with and without the signature header", () => {
    expect(stripeSource.detect(stripeEvent, { "stripe-signature": "t=1,v1=abc" })).toBe(true);
    expect(stripeSource.detect(stripeEvent, {})).toBe(true);
  });

  it("does not claim other vendors' `object: event` envelopes", () => {
    const openai = {
      object: "event",
      id: "evt_685343a1381c819085d44c354e1b330e",
      type: "response.completed",
      created_at: 1750287018,
      data: { id: "resp_abc123" },
    };
    const perplexity = {
      id: "evt_1",
      object: "event",
      type: "monitor.changes.detected",
      data: { monitor: { id: "mon_01", name: "x" }, run: {} },
    };
    expect(stripeSource.detect(openai, {})).toBe(false);
    expect(stripeSource.detect(perplexity, {})).toBe(false);
    expect(stripeSource.detect({ object: "event", type: "x.y", data: { object: "str" } }, {})).toBe(false);
  });

  it("formats amount, description and id", () => {
    expect(stripeSource.extract(stripeEvent, {})).toEqual({
      title: "Stripe: charge failed",
      message: "$19.99\nOrder 42\nch_1",
      priority: 4,
      tags: ["stripe", "charge"],
    });
  });

  // https://docs.stripe.com/currencies: special cases and zero-decimal list
  it.each([
    ["isk", 500_00, "ISK\u00a0500"],
    ["ugx", 500_00, "UGX\u00a0500"],
    ["huf", 1045, "HUF\u00a010.45"],
    ["idr", 500_00, "IDR\u00a0500"],
    ["krw", 500, "₩500"],
    ["mga", 500, "MGA\u00a0500"],
    ["kwd", 1500, "KWD\u00a01.500"],
  ])("formats %s in its Stripe unit", (currency, amount, text) => {
    const body = { type: "charge.succeeded", data: { object: { amount, currency } } };
    expect(stripeSource.extract(body, {}).message).toBe(text);
  });

  it("shows the refunded amount, not the charged one", () => {
    const object = { id: "ch_1", amount: 10000, amount_refunded: 500, currency: "eur" };
    expect(stripeSource.extract({ type: "charge.refunded", data: { object } }, {}).message).toBe(
      "Refunded: €5.00 of €100.00\nch_1"
    );
  });

  it.each([
    ["charge.failed", { failure_message: "Your card was declined." }],
    ["payment_intent.payment_failed", { last_payment_error: { message: "Your card was declined." } }],
    ["refund.failed", { failure_reason: "Your card was declined." }],
  ])("shows the reason for %s", (type, object) => {
    expect(stripeSource.extract({ type, data: { object } }, {}).message).toBe("Reason: Your card was declined.");
  });

  it("marks test mode events", () => {
    const body = { type: "charge.succeeded", data: { object: { id: "ch_1" } } };
    expect(stripeSource.extract({ ...body, livemode: false }, {}).message).toBe("Test mode\nch_1");
    expect(stripeSource.extract({ ...body, livemode: true }, {}).message).toBe("ch_1");
  });
});
