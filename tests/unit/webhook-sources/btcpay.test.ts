import { describe, it, expect } from "vitest";
import { btcpaySource } from "@/lib/webhook-extract/sources/btcpay";

// Field names from BTCPay's webhook spec:
// https://raw.githubusercontent.com/btcpayserver/btcpayserver/master/BTCPayServer/wwwroot/swagger/v1/swagger.template.webhooks.json
// `metadata` is the invoice's user-supplied metadata; `orderId` is the optional, nullable field of
// the InvoiceMetadata schema in BTCPayServer/wwwroot/swagger/v1/swagger.template.invoices.json.
const headers = { "btcpay-sig": "sha256=abc" };
const invoice = (type: string, extra: Record<string, unknown> = {}) => ({
  deliveryId: "Dn6nyuDvSAiXvMzNkkFCcp",
  webhookId: "8jQqXaXyFJcFbpwr2u1nxD",
  originalDeliveryId: "Dn6nyuDvSAiXvMzNkkFCcp",
  isRedelivery: false,
  type,
  timestamp: 1765000000,
  storeId: "9CiNzKoANXxmk5ayZngSXrHTiVvvgCrwrpFQd4m2K776",
  invoiceId: "PdNUA4M8Xkf6zrADskkiTc",
  metadata: { orderId: "1001" },
  ...extra,
});

describe("btcpaySource", () => {
  it("detects the BTCPay signature header only", () => {
    expect(btcpaySource.detect(invoice("InvoiceSettled"), headers)).toBe(true);
    expect(btcpaySource.detect(invoice("InvoiceSettled"), {})).toBe(false);
  });

  it("formats a settled invoice", () => {
    const r = btcpaySource.extract(invoice("InvoiceSettled", { manuallyMarked: false, overPaid: true }), headers);
    expect(r.title).toBe("BTCPay: invoice settled (PdNUA4M8Xkf6zrADskkiTc)");
    expect(r.message).toBe(["Overpaid", "Order 1001", "Store 9CiNzKoANXxmk5ayZngSXrHTiVvvgCrwrpFQd4m2K776"].join("\n"));
    expect(r.priority).toBeNull();
    expect(r.tags).toEqual(["btcpay", "invoicesettled"]);
  });

  it("prioritizes invalid and expired invoices", () => {
    expect(btcpaySource.extract(invoice("InvoiceInvalid", { manuallyMarked: true }), headers)).toMatchObject({
      title: "BTCPay: invoice invalid (PdNUA4M8Xkf6zrADskkiTc)",
      priority: 4,
    });
    const expired = btcpaySource.extract(invoice("InvoiceExpired", { partiallyPaid: true }), headers);
    expect(expired.priority).toBe(4);
    expect(expired.message).toContain("Partially paid");
  });

  it("notes payments after expiration and redeliveries", () => {
    const r = btcpaySource.extract(
      invoice("InvoiceReceivedPayment", { afterExpiration: true, paymentMethodId: "BTC-CHAIN", isRedelivery: true }),
      headers,
    );
    expect(r.title).toBe("BTCPay: invoice received payment (PdNUA4M8Xkf6zrADskkiTc)");
    expect(r.message).toContain("Paid after expiration");
    expect(r.message).toContain("Payment method BTC-CHAIN");
    expect(r.message).toContain("Redelivery");
    expect(r.priority).toBe(4);
  });

  it("needs merchant action for partially paid expired invoices", () => {
    expect(btcpaySource.extract(invoice("InvoiceExpired", { partiallyPaid: true }), headers).priority).toBe(4);
    expect(btcpaySource.extract(invoice("InvoiceExpired", { partiallyPaid: false }), headers).priority).toBe(3);
    expect(
      btcpaySource.extract(invoice("InvoiceReceivedPayment", { afterExpiration: false }), headers).priority,
    ).toBeNull();
  });

  it("shows the payment value from the Payment schema", () => {
    const r = btcpaySource.extract(
      invoice("InvoicePaymentSettled", { paymentMethodId: "BTC-CHAIN", payment: { id: "p1", value: "0.00010000", fee: "0.0000012" } }),
      headers,
    );
    expect(r.message).toContain("Payment 0.00010000 (BTC-CHAIN)");
  });

  it("names payouts by their id", () => {
    const r = btcpaySource.extract(
      { type: "PayoutApproved", storeId: "s1", payoutId: "po1", payoutState: "AwaitingPayment" },
      headers,
    );
    expect(r.title).toBe("BTCPay: payout approved (po1)");
  });

  it("does not throw on a malformed payload", () => {
    expect(() => btcpaySource.extract({ type: 5, metadata: "x" }, headers)).not.toThrow();
    expect(btcpaySource.extract({}, headers).title).toBe("BTCPay: event");
  });
});
