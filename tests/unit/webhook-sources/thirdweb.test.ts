import { describe, it, expect } from "vitest";
import { thirdwebSource } from "@/lib/webhook-extract/sources/thirdweb";

// Bridge example payload from https://portal.thirdweb.com/bridge/webhooks; field names and
// enums match the SDK schema thirdweb-dev/js packages/thirdweb/src/bridge/Webhook.ts.
const bridge = {
  version: 2,
  type: "pay.onchain-transaction",
  data: {
    transactionId: "0x7baae858e28628fe57cb0ca93c86fcda68f556563199cb4472044bfd9fbe5ec8",
    paymentId: "0xbea711bf1da223b29b176cff7f01596834dd63c7ad85477a3504f4b9285b33a2",
    clientId: "c56b27030ad22846003fafbb4302b5d7",
    action: "SELL",
    status: "COMPLETED",
    originToken: {
      chainId: 466,
      address: "0x675C3ce7F43b00045a4Dab954AF36160fb57cB45",
      symbol: "USDC",
      name: "USD Coin",
      decimals: 6,
      priceUsd: 0.99995,
      iconUri: "https://coin-images.coingecko.com/coins/images/6319/large/usdc.png?1696506694",
    },
    originAmount: "24875000",
    destinationToken: {
      chainId: 8453,
      address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      symbol: "USDC",
      name: "USD Coin",
      decimals: 6,
      priceUsd: 0.99995,
      iconUri: "https://coin-images.coingecko.com/coins/images/6319/large/usdc.png?1696506694",
    },
    destinationAmount: "24794905",
    sender: "0xb4523A0D69612B9A4629A70E42021B2F384CC8Fa",
    receiver: "0x044A83bA68f36CF1F27836Cb93614f86d8B0ea96",
    type: "sell",
    transactions: [
      { chainId: 466, transactionHash: "0xc507bde1da0832d097c2160aacc2c9333ac3a0516c8dca4fb955f4c949da1ef6" },
      { chainId: 8453, transactionHash: "0xc44b372284061a11ec96c67acfc96a67cc6180d14753b55a93c1f780d16ddc95" },
    ],
    developerFeeBps: 20,
    developerFeeRecipient: "0x66d3d733e597bdf8b794ab6e13c8f2be0fcda39b",
  },
};
const bridgeHeaders = { "x-payload-signature": "abc", "x-timestamp": "1765000000" };

// Onramp fixture from thirdweb-dev/js packages/thirdweb/src/bridge/Webhook.test.ts ("onramp tx"),
// with amount stringified as that test sends it.
const onramp = {
  data: {
    amount: "100",
    currency: "USD",
    currencyAmount: 100,
    id: "onramp123",
    onramp: "moonpay",
    paymentLinkId: "plink_123",
    purchaseData: {},
    receiver: "0x1234567890123456789012345678901234567890",
    sender: "0x1234567890123456789012345678901234567890",
    status: "COMPLETED",
    token: {
      address: "0x1234567890123456789012345678901234567890",
      chainId: 1,
      decimals: 18,
      iconUri: "https://example.com/icon.png",
      name: "Token",
      priceUsd: 1.0,
      symbol: "TKN",
    },
    transactionHash: "0x1234567890123456789012345678901234567890",
  },
  type: "pay.onramp-transaction",
  version: 2,
};

// "Example mined transaction" from https://portal.thirdweb.com/engine/v2/features/webhooks
// (user operation fields omitted; all null there).
const engine = (extra: Record<string, unknown> = {}) => ({
  queueId: "1411246e-b1c8-4f5d-9a25-8c1f40b54e55",
  status: "mined",
  onchainStatus: "success",
  queuedAt: "2023-09-29T22:01:31.031Z",
  sentAt: "2023-09-29T22:01:41.580Z",
  minedAt: "2023-09-29T22:01:44.000Z",
  errorMessage: null,
  cancelledAt: null,
  retryCount: 0,
  chainId: 80001,
  fromAddress: "0x3ecdbf3b911d0e9052b64850693888b008e18373",
  toAddress: "0x365b83d67d5539c6583b9c0266a548926bf216f4",
  data: "0xa9059cbb0000000000000000000000003ecdbf3b911d0e9052b64850693888b008e183730000000000000000000000000000000000000000000000000000000000000064",
  value: "0x00",
  nonce: 1786,
  gasLimit: "39580",
  maxFeePerGas: "2063100466",
  maxPriorityFeePerGas: "1875545856",
  gasPrice: "1875545871",
  transactionType: 2,
  transactionHash: "0xc3ffa42dd4734b017d483e1158a2e936c8a97dd1aa4e4ce11df80ac8e81d2c7e",
  sentAtBlockNumber: 40660021,
  blockNumber: 40660026,
  functionName: "transfer",
  functionArgs: "0x3ecdbf3b911d0e9052b64850693888b008e18373,100",
  extension: "none",
  deployedContractAddress: null,
  deployedContractType: null,
  ...extra,
});
const engineHeaders = { "x-engine-signature": "abc", "x-engine-timestamp": "1765000000" };

describe("thirdwebSource", () => {
  it("detects Bridge and Engine signature headers", () => {
    expect(thirdwebSource.detect(bridge, bridgeHeaders)).toBe(true);
    expect(thirdwebSource.detect(bridge, { "x-pay-signature": "abc", "x-pay-timestamp": "1" })).toBe(true);
    expect(thirdwebSource.detect(engine(), engineHeaders)).toBe(true);
    expect(thirdwebSource.detect(bridge, {})).toBe(false);
    expect(thirdwebSource.detect(engine(), { "x-signature": "abc" })).toBe(false);
  });

  it("formats a completed Bridge sell with decimal amounts", () => {
    const r = thirdwebSource.extract(bridge, bridgeHeaders);
    expect(r.title).toBe("Bridge sell completed: 24.875 USDC → 24.794905 USDC");
    expect(r.message).toBe(
      [
        "From 0xb4523A0D69612B9A4629A70E42021B2F384CC8Fa (chain 466)",
        "To 0x044A83bA68f36CF1F27836Cb93614f86d8B0ea96 (chain 8453)",
        "- tx 0xc507bde1da0832d097c2160aacc2c9333ac3a0516c8dca4fb955f4c949da1ef6 (chain 466)",
        "- tx 0xc44b372284061a11ec96c67acfc96a67cc6180d14753b55a93c1f780d16ddc95 (chain 8453)",
      ].join("\n"),
    );
    expect(r.priority).toBeNull();
    expect(r.tags).toEqual(["thirdweb", "bridge", "completed", "sell"]);
  });

  it("flags a failed Bridge transaction and keeps raw amounts without decimals", () => {
    const r = thirdwebSource.extract(
      { ...bridge, data: { ...bridge.data, status: "FAILED", destinationToken: { symbol: "ETH" } } },
      bridgeHeaders,
    );
    expect(r.title).toBe("Bridge sell failed: 24.875 USDC → 24794905 (raw units, ETH)");
    expect(r.priority).toBe(4);
  });

  it("accepts decimals as a numeric string", () => {
    const r = thirdwebSource.extract(
      { ...bridge, data: { ...bridge.data, originToken: { ...bridge.data.originToken, decimals: "6" } } },
      bridgeHeaders,
    );
    expect(r.title).toBe("Bridge sell completed: 24.875 USDC → 24.794905 USDC");
  });

  it("never shifts a numeric amount beyond 2^53 and marks it approximate", () => {
    const amount = (originAmount: unknown) =>
      thirdwebSource.extract(
        { ...bridge, data: { ...bridge.data, originAmount, originToken: { symbol: "ETH", decimals: 18 } } },
        bridgeHeaders,
      ).title;
    expect(amount(1500000000000000000000)).toBe(
      "Bridge sell completed: ≈1500000000000000000000 (raw units, ETH) → 24.794905 USDC",
    );
    expect(amount("1500000000000000000000")).toBe("Bridge sell completed: 1500 ETH → 24.794905 USDC");
    expect(amount(2500000)).toBe("Bridge sell completed: 0.0000000000025 ETH → 24.794905 USDC");
  });

  it("formats an onramp", () => {
    const r = thirdwebSource.extract(onramp, bridgeHeaders);
    expect(r.title).toBe("Onramp completed: 100 USD → 0.0000000000000001 TKN");
    expect(r.message).toBe(
      [
        "Provider moonpay",
        "To 0x1234567890123456789012345678901234567890 (chain 1)",
        "tx 0x1234567890123456789012345678901234567890",
        "Onramp onramp123",
      ].join("\n"),
    );
    expect(r.priority).toBeNull();
    expect(r.tags).toEqual(["thirdweb", "onramp", "completed", "moonpay"]);
    expect(
      thirdwebSource.extract({ ...onramp, data: { ...onramp.data, status: "FAILED", transactionHash: undefined } }, bridgeHeaders),
    ).toMatchObject({ title: "Onramp failed: 100 USD → 0.0000000000000001 TKN", priority: 4 });
  });

  it("formats an errored Engine transaction", () => {
    const r = thirdwebSource.extract(
      engine({ status: "errored", onchainStatus: null, errorMessage: "Insufficient funds", transactionHash: null }),
      engineHeaders,
    );
    expect(r.title).toBe("Transaction errored: transfer (chain 80001)");
    expect(r.message).toBe(
      ["Insufficient funds", "Queue 1411246e-b1c8-4f5d-9a25-8c1f40b54e55"].join("\n"),
    );
    expect(r.priority).toBe(4);
    expect(r.tags).toEqual(["thirdweb", "engine", "errored"]);
  });

  it("formats mined and reverted Engine transactions", () => {
    expect(thirdwebSource.extract(engine(), engineHeaders)).toMatchObject({
      title: "Transaction mined: transfer (chain 80001)",
      priority: null,
    });
    expect(thirdwebSource.extract(engine({ onchainStatus: "reverted", chainId: 137 }), engineHeaders)).toMatchObject({
      title: "Transaction reverted: transfer (chain 137)",
      priority: 4,
    });
  });

  // Body built in thirdweb-dev/engine src/worker/tasks/mine-transaction-worker.ts.
  it("formats an Engine backend wallet low balance alert", () => {
    const r = thirdwebSource.extract(
      {
        chainId: 137,
        walletAddress: "0x3ecdbf3b911d0e9052b64850693888b008e18373",
        minimumBalance: "2000000000000000",
        currentBalance: "1000000000000000",
        message:
          "LowBalance: The backend wallet 0x3ecdbf3b911d0e9052b64850693888b008e18373 on chain 137 has 0.001 gas remaining.",
      },
      engineHeaders,
    );
    expect(r.title).toBe("Backend wallet low balance: 0x3ecd…8373 (chain 137)");
    expect(r.message).toBe(
      "LowBalance: The backend wallet 0x3ecdbf3b911d0e9052b64850693888b008e18373 on chain 137 has 0.001 gas remaining.",
    );
    expect(r.priority).toBe(4);
    expect(r.tags).toEqual(["thirdweb", "engine", "backend_wallet_balance"]);
  });

  it("does not throw on a malformed payload", () => {
    expect(() => thirdwebSource.extract({ data: "x", type: 5 }, bridgeHeaders)).not.toThrow();
    expect(() =>
      thirdwebSource.extract(
        { ...bridge, data: { ...bridge.data, originAmount: "1e5", originToken: { symbol: "X", decimals: -3 } } },
        bridgeHeaders,
      ),
    ).not.toThrow();
    expect(thirdwebSource.extract({}, engineHeaders).title).toBe("Transaction update");
  });
});
