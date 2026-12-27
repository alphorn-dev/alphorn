import {
  resolvePath,
  str,
  num,
  lines,
  tags,
  formatMinorUnits,
  type AutoSource,
  type Body,
  type AutoResult,
} from "./util";

function stripe(body: Body): AutoResult {
  const type = str(body, "type");
  const obj = resolvePath(body, "data.object");
  const amount = num(obj, "amount") ?? num(obj, "amount_due") ?? num(obj, "amount_total");
  const currency = str(obj, "currency");
  const money = amount !== null && currency ? formatMinorUnits(amount, currency) : "";
  // On a refunded charge `amount` stays the charged amount.
  const refunded = type === "charge.refunded" ? num(obj, "amount_refunded") : null;
  const reason =
    str(obj, "failure_message") || str(obj, "last_payment_error.message") || str(obj, "failure_reason");
  const failed = /failed|dispute|past_due/.test(type);
  return {
    title: `Stripe: ${type.replace(/[._]/g, " ")}`,
    message: lines(
      body.livemode === false ? "Test mode" : "",
      refunded !== null && money ? `Refunded: ${formatMinorUnits(refunded, currency)} of ${money}` : money,
      reason && `Reason: ${reason}`,
      str(obj, "description"),
      str(obj, "id")
    ),
    priority: failed ? 4 : null,
    tags: tags("stripe", type.split(".")[0]),
  };
}

export const stripeSource: AutoSource = {
  id: "stripe",
  detect: (body, headers) =>
    Boolean(headers["stripe-signature"]) ||
    // Every Stripe event carries the resource as data.object; OpenAI and Perplexity also send
    // `object: "event"` envelopes, but without it.
    (body.object === "event" &&
      str(body, "type") !== "" &&
      typeof resolvePath(body, "data.object") === "object" &&
      resolvePath(body, "data.object") !== null),
  extract: (body) => stripe(body),
};
