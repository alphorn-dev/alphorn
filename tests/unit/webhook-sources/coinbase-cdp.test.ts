import { describe, it, expect } from "vitest";
import { coinbaseCdpSource } from "@/lib/webhook-extract/sources/coinbase-cdp";
import { SOURCES } from "@/lib/webhook-extract/sources";

// Delivery headers from https://docs.cdp.coinbase.com/webhooks/verify-signatures.md
const headers = (type: string) => ({
  "x-webhook-signature": "t=1728394718,v0=9f8e7d6c5b4a,h=content-type x-event-id x-event-type,v1=a1b2c3d4e5f6",
  "x-event-id": "3a3dd092-55ce-4832-97d9-0e1ab928c79b",
  "x-event-type": type,
});

// Flat onchain.activity.detected body: example on https://docs.cdp.coinbase.com/webhooks/onchain-activity/overview.md,
// matching OnchainActivityDetectedEvent in @coinbase/cdp-sdk 1.64.1 (openapi-client schemas).
const onchainFlat = {
  block_number: 38218578,
  contract_address: "0x125E6687d4313864e53df431d5425969c15Eb2F",
  event_name: "Transfer",
  event_signature: "Transfer(address,address,uint256)",
  log_index: 755,
  network: "base-mainnet",
  parameters: {
    from: "0x0000000005f122FDDe066942195c10106d490486",
    to: "0x0000000000000000000000000000000000000000",
    value: "637064239",
  },
  timestamp: "2025-11-15T17:08:24Z",
  transaction_from: "0x0000000005f122FDDe066942195c10106d490486",
  transaction_hash: "0xf1bdb4c4c48dd1c3c43b720890200f4d5a170c856b5c01ad1ab14e69ec",
  transaction_to: "0x0000000005f122FDDe066942195c10106d490486",
};

// Enveloped example from https://docs.cdp.coinbase.com/webhooks/verify-signatures.md (hashes abbreviated there).
const onchainEnvelope = {
  id: "evt_1a2b3c4d5e6f",
  type: "onchain.activity.detected",
  createdAt: "2025-10-08T13:58:38.681893Z",
  data: {
    subscriptionId: "sub_abc123",
    networkId: "base-mainnet",
    blockNumber: 12345678,
    blockHash: "0xabc123...",
    transactionHash: "0xdef456...",
    logIndex: 42,
    contractAddress: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
    eventName: "Transfer",
    from: "0xf20d2e37514195ebedb0bc735ba6090ce103d38c",
    to: "0x1234567890123456789012345678901234567890",
    value: 1000000,
  },
};

// payments.transfers.failed: envelope from PaymentsTransfersFailedEvent in @coinbase/cdp-sdk 1.64.1,
// values from https://docs.cdp.coinbase.com/webhooks/transfers/example-payloads.md
const transferFailed = {
  eventID: "6c5a2b1e-0d4f-4b8a-9e3c-7f1d2a3b4c5d",
  eventType: "payments.transfers.failed",
  timestamp: "2025-01-01T00:00:00Z",
  data: {
    transferId: "transfer_6c5a2b1e-0d4f-4b8a-9e3c-7f1d2a3b4c5d",
    status: "failed",
    createdAt: "2025-01-01T00:00:00Z",
    sourceAmount: "103.50",
    sourceAsset: "usd",
    targetAmount: "100.00",
    targetAsset: "usdc",
    source: { accountId: "account_af2937b0-9846-4fe7-bfe9-ccc22d935114", asset: "usd" },
    target: { address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", network: "base", asset: "usdc" },
    failureReason: "Insufficient balance to complete this transfer.",
  },
};

// From https://docs.cdp.coinbase.com/webhooks/payment-acceptance/example-payloads.md
const authorizationFailed = {
  eventId: "evt_a1b2c3d4-e5f6-7890-abcd-ef1234567890",
  eventType: "acceptance.payment_session.authorization_failed",
  timestamp: "2026-05-16T12:02:00Z",
  data: {
    paymentSession: {
      paymentSessionId: "paymentSession_82c879c1-84e1-44ed-a8c2-1ac239cf09ad",
      entityId: "entity_af2937b0-9846-4fe7-bfe9-ccc22d935114",
      status: "authorization_failed",
      amount: "100.00",
      asset: "usdc",
      target: { accountId: "account_af2937b0-9846-4fe7-bfe9-ccc22d935114", asset: "usd" },
      balances: { capturable: "0", captured: "0", refundable: "0", refunded: "0" },
      createdAt: "2026-05-16T12:00:00.000Z",
      updatedAt: "2026-05-16T12:02:00.000Z",
    },
    authorization: {
      authorizationId: "authorization_93d980d2-95f2-55fe-b9d3-2bd340cf10be",
      status: "failed",
      amount: "100.00",
      error: {
        code: "insufficient_funds",
        message: "The payer does not have sufficient funds.",
        occurredAt: "2026-05-16T12:02:00.000Z",
      },
      createdAt: "2026-05-16T12:01:00.000Z",
      updatedAt: "2026-05-16T12:02:00.000Z",
    },
  },
};

// Headless onramp sample from https://docs.cdp.coinbase.com/webhooks/onramp.md (flat, eventType at top level).
const onrampSuccess = {
  orderId: "123e4567-e89b-12d3-a456-426614174000",
  eventType: "onramp.transaction.success",
  paymentTotal: "100.75",
  paymentSubtotal: "100",
  paymentCurrency: "USD",
  paymentMethod: "GUEST_CHECKOUT_APPLE_PAY",
  purchaseAmount: "100.000000",
  purchaseCurrency: "USDC",
  fees: [
    { feeType: "FEE_TYPE_NETWORK", feeAmount: "0.5", feeCurrency: "USD" },
    { feeType: "FEE_TYPE_EXCHANGE", feeAmount: "0.25", feeCurrency: "USD" },
  ],
  exchangeRate: "1",
  destinationAddress: "0x1234567890abcdef1234567890abcdef12345678",
  destinationNetwork: "base",
  status: "ONRAMP_ORDER_STATUS_COMPLETED",
  txHash: "0xabcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890",
  createdAt: "2025-09-10T10:30:00Z",
  updatedAt: "2025-09-10T10:35:00Z",
  partnerUserRef: "example_user_ref",
};

// wallet.transaction.failed: WalletEvmTransactionFailedPayload in @coinbase/cdp-sdk 1.64.1 (no type in the
// body, so only the X-Event-Type header names it); values as in https://docs.cdp.coinbase.com/webhooks/wallets.md
const walletFailed = {
  transaction_hash: "0x123...",
  address: "0xabc...",
  network: "base-sepolia",
  user_id: "end-user-123",
  failed_at: "2024-01-15T10:30:00Z",
};

describe("coinbaseCdpSource", () => {
  it("detects deliveries by X-Event-Type or by envelope", () => {
    expect(coinbaseCdpSource.detect(onchainFlat, headers("onchain.activity.detected"))).toBe(true);
    expect(coinbaseCdpSource.detect(walletFailed, headers("wallet.transaction.failed"))).toBe(true);
    expect(coinbaseCdpSource.detect(onchainEnvelope, {})).toBe(true);
    expect(coinbaseCdpSource.detect(transferFailed, {})).toBe(true);
    expect(coinbaseCdpSource.detect(authorizationFailed, {})).toBe(true);
    expect(coinbaseCdpSource.detect(onrampSuccess, {})).toBe(true);
  });

  it("does not claim other payloads", () => {
    const others = [
      { type: "INSERT", table: "orders", schema: "public", record: { id: 1 }, old_record: null },
      { object: "event", type: "charge.succeeded", data: { object: {} } },
      { object: "event", id: "evt_1", type: "response.completed", data: { id: "resp_1" } },
      { event_id: "evt_1", event_type: "transaction.completed", notification_id: "ntf_1", data: {} },
      { type: "PENDING_MULTISIG_TRANSACTION", address: "0x5afe3855358e112b5647b952709e6165e1c1eeee", safeTxHash: "0xabc", chainId: "1" },
      { webhookId: "wh_test", type: "ADDRESS_ACTIVITY", event: { network: "ETH_MAINNET", activity: [] } },
      { streamId: "s1", chainId: "0x1", confirmed: true, block: { number: "1" }, erc20Transfers: [], txs: [] },
      // A Coinbase-looking type without any envelope or header.
      { type: "wallet.transaction.failed" },
    ];
    for (const body of others) expect(coinbaseCdpSource.detect(body, {})).toBe(false);
    // Netlify also signs with X-Webhook-Signature; that header alone is not enough.
    expect(coinbaseCdpSource.detect({ site_id: "abc" }, { "x-webhook-signature": "eyJ.x.y" })).toBe(false);
    expect(coinbaseCdpSource.detect(onchainFlat, { "x-event-type": "push", "x-event-id": "1" })).toBe(false);
  });

  it("is not claimed by any other registered source", () => {
    const cases: [Record<string, unknown>, Record<string, string>][] = [
      [onchainFlat, headers("onchain.activity.detected")],
      [walletFailed, headers("wallet.transaction.failed")],
      [onchainEnvelope, {}],
      [transferFailed, {}],
      [authorizationFailed, {}],
      [onrampSuccess, {}],
    ];
    for (const [body, h] of cases) {
      expect(SOURCES.filter((s) => s.id !== "coinbase-cdp" && s.detect(body, h)).map((s) => s.id)).toEqual([]);
    }
  });

  it("formats a flat onchain activity event", () => {
    const r = coinbaseCdpSource.extract(onchainFlat, headers("onchain.activity.detected"));
    expect(r.title).toBe("[base-mainnet] Transfer 0x0000…0486 → 0x0000…0000");
    expect(r.message).toBe(
      [
        "Value: 637064239 (raw units)",
        "Contract: 0x125E6687d4313864e53df431d5425969c15Eb2F",
        "tx 0xf1bdb4c4c48dd1c3c43b720890200f4d5a170c856b5c01ad1ab14e69ec",
      ].join("\n"),
    );
    expect(r.priority).toBeNull();
    expect(r.tags).toEqual(["coinbase", "onchain", "base-mainnet"]);
  });

  it("formats the enveloped onchain activity example", () => {
    const r = coinbaseCdpSource.extract(onchainEnvelope, {});
    expect(r.title).toBe("[base-mainnet] Transfer 0xf20d…d38c → 0x1234…7890");
    expect(r.message).toBe(
      ["Value: 1000000 (raw units)", "Contract: 0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", "tx 0xdef456..."].join("\n"),
    );
  });

  it("marks numeric values beyond 2^53 as approximate, in plain digits", () => {
    const value = (v: unknown) =>
      coinbaseCdpSource.extract({ ...onchainEnvelope, data: { ...onchainEnvelope.data, value: v } }, {}).message.split("\n")[0];
    // JSON.parse has already rounded this literal before the source sees it.
    expect(value(JSON.parse("1234567890123456789"))).toBe("Value: ≈1234567890123456800 (raw units)");
    expect(value(1e21)).toBe("Value: ≈1000000000000000000000 (raw units)");
    expect(value("1234567890123456789")).toBe("Value: 1234567890123456789 (raw units)");
  });

  it("formats a failed transfer with amounts and reason", () => {
    const r = coinbaseCdpSource.extract(transferFailed, {});
    expect(r.title).toBe("Coinbase CDP: payments transfers failed");
    expect(r.message).toBe(
      [
        "Amount: 103.50 USD → 100.00 USDC",
        "Status: failed",
        "Reason: Insufficient balance to complete this transfer.",
      ].join("\n"),
    );
    expect(r.priority).toBe(4);
    expect(r.tags).toEqual(["coinbase", "payments"]);
  });

  it("formats a failed payment authorization", () => {
    const r = coinbaseCdpSource.extract(authorizationFailed, {});
    expect(r.title).toBe("Coinbase CDP: acceptance payment session authorization failed");
    expect(r.message).toBe(
      ["Amount: 100.00 USDC", "Status: authorization_failed", "Reason: The payer does not have sufficient funds."].join(
        "\n",
      ),
    );
    expect(r.priority).toBe(4);
    expect(r.tags).toEqual(["coinbase", "acceptance"]);
  });

  it("formats an onramp purchase", () => {
    const r = coinbaseCdpSource.extract(onrampSuccess, {});
    expect(r.title).toBe("Coinbase CDP: onramp transaction success");
    expect(r.message).toBe(
      [
        "Amount: 100.000000 USDC",
        "Network: base",
        "Status: ONRAMP_ORDER_STATUS_COMPLETED",
        "tx 0xabcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890",
      ].join("\n"),
    );
    expect(r.priority).toBeNull();
    expect(r.tags).toEqual(["coinbase", "onramp", "base"]);
  });

  it("formats a failed wallet transaction named only by the header", () => {
    const r = coinbaseCdpSource.extract(walletFailed, headers("wallet.transaction.failed"));
    expect(r.title).toBe("Coinbase CDP: wallet transaction failed");
    expect(r.message).toBe(["Network: base-sepolia", "Address: 0xabc...", "tx 0x123..."].join("\n"));
    expect(r.priority).toBe(4);
    expect(r.tags).toEqual(["coinbase", "wallet", "base-sepolia"]);
  });

  it("does not throw on a malformed payload", () => {
    const bad = { eventType: "wallet.activity.detected", timestamp: "x", data: { parameters: [1], from: 5, network: {} } };
    expect(coinbaseCdpSource.detect(bad, {})).toBe(true);
    expect(() => coinbaseCdpSource.extract(bad, {})).not.toThrow();
  });
});
