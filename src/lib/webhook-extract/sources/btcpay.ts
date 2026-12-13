// BTCPay Server webhooks, signed with the BTCPay-Sig header:
// https://raw.githubusercontent.com/btcpayserver/btcpayserver/master/BTCPayServer/wwwroot/swagger/v1/swagger.template.webhooks.json
// Body { deliveryId, webhookId, originalDeliveryId, isRedelivery, type, timestamp, storeId } plus
// invoiceId / metadata on invoice events, payoutId on payout events, paymentRequestId on
// payment request events. InvoiceReceivedPayment / InvoicePaymentSettled carry `payment`
// (Payment schema: `value` is a decimal string in the paymentMethodId's currency); other events
// have no amounts. metadata.orderId is the optional order id of the InvoiceMetadata schema
// (both schemas in swagger.template.invoices.json in the same folder).

import { lines, lookup, resolvePath, str, tags, type AutoResult, type AutoSource, type Body } from "./util";

const PRIORITY: Record<string, number> = { InvoiceInvalid: 4, InvoiceExpired: 3 };

const FLAGS: [string, string][] = [
  ["overPaid", "Overpaid"],
  ["partiallyPaid", "Partially paid"],
  ["afterExpiration", "Paid after expiration"],
  ["manuallyMarked", "Marked manually"],
  ["isRedelivery", "Redelivery"],
];

function btcpay(body: Body): AutoResult {
  const type = str(body, "type");
  const readable = type.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
  const id = str(body, "invoiceId") || str(body, "payoutId") || str(body, "paymentRequestId");
  const method = str(body, "paymentMethodId");
  const order = str(body, "metadata.orderId");
  const paid = str(body, "payment.value");
  // A payment after expiration or a partially paid expired invoice needs the merchant to act.
  const needsAction =
    (type === "InvoiceReceivedPayment" && resolvePath(body, "afterExpiration") === true) ||
    (type === "InvoiceExpired" && resolvePath(body, "partiallyPaid") === true);
  return {
    title: `BTCPay: ${readable || "event"}${id ? ` (${id})` : ""}`,
    message: lines(
      ...FLAGS.map(([field, label]) => (resolvePath(body, field) === true ? label : "")),
      paid && `Payment ${paid}${method ? ` (${method})` : ""}`,
      method && `Payment method ${method}`,
      order && `Order ${order}`,
      str(body, "storeId") && `Store ${str(body, "storeId")}`,
    ),
    priority: needsAction ? 4 : (lookup(PRIORITY, type) ?? null),
    tags: tags("btcpay", type.toLowerCase()),
  };
}

export const btcpaySource: AutoSource = {
  id: "btcpay",
  detect: (_body, headers) => Boolean(headers["btcpay-sig"]),
  extract: (body) => btcpay(body),
};
