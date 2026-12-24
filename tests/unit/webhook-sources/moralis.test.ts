import { describe, it, expect } from "vitest";
import { moralisSource } from "@/lib/webhook-extract/sources/moralis";
import { SOURCES } from "@/lib/webhook-extract/sources";

// EVM payload and erc20Transfers entry from
// https://docs.moralis.com/streams/webhooks/webhook-payloads.md
const transfer = {
  transactionHash: "0x1642a3b9b39e63d7fe571e7c22b80a5b059d2647fe4866d3f7105630f822d833",
  logIndex: "132",
  contract: "0x0041ebd11f598305d401cc1052df49219630ab79",
  from: "0x0a46413965858a6ac4ed5184d7643dc055a4fea3",
  to: "0xe496601436da37a045d8e88bbd6b2c2e17d8fe33",
  value: "499999000000000000000000",
  tokenName: "Example Token",
  tokenSymbol: "TOKEN",
  tokenDecimals: "18",
  possibleSpam: false,
  valueWithDecimals: "499999",
};
const event = (extra: Record<string, unknown> = {}) => ({
  confirmed: false,
  chainId: "0x1",
  abi: [],
  streamId: "c28d9e2e-ae9d-4fe6-9fc0-5fcde2dcdd17",
  tag: "treasury",
  retries: 0,
  block: { number: "18000000", hash: "0xabc", timestamp: "1693000000" },
  logs: [],
  txs: [],
  txsInternal: [],
  erc20Transfers: [transfer],
  erc20Approvals: [],
  nftTransfers: [],
  nftApprovals: { ERC721: [], ERC1155: [] },
  ...extra,
});

// Test webhook from https://docs.moralis.com/streams/webhooks/test-webhooks.md
const testWebhook = {
  abi: {},
  block: { number: "", hash: "", timestamp: "" },
  txs: [],
  txsInternal: [],
  logs: [],
  chainId: "",
  confirmed: true,
  retries: 0,
  tag: "",
  streamId: "",
  erc20Approvals: [],
  erc20Transfers: [],
  nftApprovals: { ERC1155: [], ERC721: [] },
  nftTransfers: [],
};

// nftTransfers entry from the "NFT Transfers" section of
// https://docs.moralis.com/streams/webhooks/webhook-payloads.md (fields match INFTTransfer in
// @moralisweb3/streams-typings 1.0.7).
const nftTransfer = {
  operator: null,
  from: "0x74f64bebb1a9615fc7c2ead9c894b6ffd1803582",
  to: "0xe496601436da37a045d8e88bbd6b2c2e17d8fe33",
  tokenId: "0",
  amount: "1",
  transactionHash: "0x5ecd6b57593ab2f4f3e39fbb3318a3933e2cf9fdcf5b7ca671fb0fc2ce9dc4b5",
  logIndex: "72",
  contract: "0x26b4e79bca1a550ab26a8e533be97c40973b2671",
  possibleSpam: false,
  tokenName: "Test",
  tokenSymbol: "SYMBOL",
  tokenContractType: "ERC721",
};

// txs entry from the "Native Transactions" section of the same page (Transaction type in the typings).
const nativeTx = {
  hash: "0xd68700a0e2abd9c041eb236812e4194bf91c8182a2b03065887ab0f33d5c2958",
  gas: "149200",
  gasPrice: "13670412399",
  nonce: "57995",
  transactionIndex: "52",
  fromAddress: "0x839d4641f97153b0ff26ab837860c479e2bd0242",
  toAddress: "0x1111111254eeb25477b68fb85ed929f73a960582",
  value: "0",
  type: "2",
  receiptCumulativeGasUsed: "3131649",
  receiptGasUsed: "113816",
  receiptContractAddress: null,
  receiptRoot: null,
  receiptStatus: "1",
};

// Bitcoin payload from the same page; the docs abbreviate txid and address ("abc...", "bc1q...").
const bitcoin = {
  confirmed: false,
  chainId: "btc-mainnet",
  streamId: "3f6684f3-2ba4-44d7-af0e-26ee70cab245",
  tag: "btc",
  retries: 0,
  block: { hash: "00000000000000000003c4", height: 832150, timestamp: 1709120448, txCount: 3214 },
  txs: [
    {
      txid: "abc123",
      version: 2,
      locktime: 0,
      vin: [{ txid: "prev", vout: 0, address: null, value: null }],
      vout: [{ n: 0, value: 3.13258866, scriptPubKey: { address: "bc1qexampleaddress0000", type: "witness_v0_keyhash" } }],
    },
  ],
};

// Solana payload from the same page.
const solana = {
  block: {
    slot: "410060994",
    blockHash: "7xJ9Km3V",
    blockHeight: "389230112",
    blockTime: 1743436800,
    parentSlot: "410060993",
    previousBlockHash: "9aB2cD4e",
  },
  chainId: "solana_mainnet",
  network: "mainnet",
  retries: 0,
  streamId: "3f6684f3-2ba4-44d7-af0e-26ee70cab245",
  tag: "my-solana-stream",
  confirmed: false,
  transactions: [
    {
      signature: "5KtP...signature_base58",
      slot: "410060994",
      blockTime: 1743436800,
      fee: "5000",
      err: null,
      accountKeys: ["GoSBxCH19", "TokenkegQ", "11111111"],
      instructions: [],
      innerInstructions: [],
      preTokenBalances: [],
      postTokenBalances: [],
    },
  ],
};

describe("moralisSource", () => {
  it("detects Moralis Streams payloads by shape", () => {
    expect(moralisSource.detect(event(), {})).toBe(true);
    expect(moralisSource.detect(testWebhook, { "x-signature": "abc" })).toBe(true);
    expect(moralisSource.detect(bitcoin, {})).toBe(true);
    expect(moralisSource.detect(solana, {})).toBe(true);
    for (const body of [event(), testWebhook, bitcoin, solana, event({ erc20Transfers: [], nftTransfers: [nftTransfer] })]) {
      expect(SOURCES.find((s) => s.detect(body, {}))?.id).toBe("moralis");
    }
  });

  it("does not claim other payloads", () => {
    const alchemy = { webhookId: "wh_test", type: "ADDRESS_ACTIVITY", event: { network: "ETH_MAINNET", activity: [] } };
    const supabase = { type: "INSERT", table: "orders", schema: "public", record: { id: 1 }, old_record: null };
    expect(moralisSource.detect(alchemy, {})).toBe(false);
    expect(moralisSource.detect(supabase, {})).toBe(false);
    for (const body of [
      { object: "event", type: "charge.succeeded", data: { object: {} } },
      { object: "event", id: "evt_1", type: "response.completed", data: { id: "resp_1" } },
      { event_id: "evt_1", event_type: "transaction.completed", notification_id: "ntf_1", data: {} },
      { type: "PENDING_MULTISIG_TRANSACTION", address: "0x5afe3855358e112b5647b952709e6165e1c1eeee", safeTxHash: "0xabc", chainId: "1" },
      { id: "evt_1a2b3c4d5e6f", type: "onchain.activity.detected", createdAt: "2025-10-08T13:58:38.681893Z", data: {} },
      { eventID: "evt_1", eventType: "payments.transfers.failed", timestamp: "2025-01-01T00:00:00Z", data: {} },
    ]) {
      expect(moralisSource.detect(body, {})).toBe(false);
    }
    expect(moralisSource.detect({ meta: { event_name: "order_created" } }, { "x-signature": "abc" })).toBe(false);
    expect(moralisSource.detect(event({ confirmed: "yes" }), {})).toBe(false);
  });

  it("formats a single token transfer like Alchemy", () => {
    const r = moralisSource.extract(event(), {});
    expect(r.title).toBe("Unconfirmed: [0x1] 499999 TOKEN 0x0a46…fea3 → 0xe496…fe33");
    expect(r.message).toBe(
      [
        "- 499999 TOKEN 0x0a46…fea3 → 0xe496…fe33",
        "  tx 0x1642a3b9b39e63d7fe571e7c22b80a5b059d2647fe4866d3f7105630f822d833",
        "Block 18000000 (unconfirmed)",
      ].join("\n"),
    );
    expect(r.priority).toBeNull();
    expect(r.tags).toEqual(["moralis", "treasury", "0x1", "token", "unconfirmed"]);
  });

  it("summarizes several transfers and tags spam", () => {
    const r = moralisSource.extract(
      event({ confirmed: true, erc20Transfers: [transfer, { ...transfer, possibleSpam: true, tokenSymbol: "SCAM" }] }),
      {},
    );
    expect(r.title).toBe("[0x1] 2 token transfers");
    expect(r.tags).toEqual(["moralis", "treasury", "0x1", "token", "scam", "confirmed", "spam"]);
  });

  it("shifts by tokenDecimals without valueWithDecimals, and marks raw units when decimals are unknown", () => {
    const raw = { ...transfer, valueWithDecimals: undefined };
    const title = (t: Record<string, unknown>) =>
      moralisSource.extract(event({ confirmed: true, erc20Transfers: [t] }), {}).title;
    expect(title(raw)).toBe("[0x1] 499999 TOKEN 0x0a46…fea3 → 0xe496…fe33");
    expect(title({ ...raw, tokenDecimals: 6, value: "1500000" })).toBe("[0x1] 1.5 TOKEN 0x0a46…fea3 → 0xe496…fe33");
    expect(title({ ...raw, tokenDecimals: undefined })).toBe(
      "[0x1] 499999000000000000000000 (raw units, TOKEN) 0x0a46…fea3 → 0xe496…fe33",
    );
    expect(title({ ...raw, tokenDecimals: "1e1" })).toBe(
      "[0x1] 499999000000000000000000 (raw units, TOKEN) 0x0a46…fea3 → 0xe496…fe33",
    );
  });

  it("marks only the unconfirmed delivery of a match in the title", () => {
    expect(moralisSource.extract(event(), {}).title).toMatch(/^Unconfirmed: \[0x1\] /);
    expect(moralisSource.extract(event({ confirmed: true }), {}).title).toMatch(/^\[0x1\] /);
  });

  it("flags reverted native transactions", () => {
    const r = moralisSource.extract(
      event({ confirmed: true, erc20Transfers: [], txs: [{ ...nativeTx, value: "11000000000000000", receiptStatus: "0" }] }),
      {},
    );
    expect(r.title).toBe("[0x1] failed 11000000000000000 wei 0x839d…0242 → 0x1111…0582");
    expect(r.priority).toBe(4);
    const mixed = moralisSource.extract(
      event({ confirmed: true, erc20Transfers: [], txs: [nativeTx, { ...nativeTx, receiptStatus: "0" }] }),
      {},
    );
    expect(mixed.message).toContain("- failed 0x839d…0242 → 0x1111…0582");
    expect(mixed.priority).toBe(4);
    expect(moralisSource.extract(event({ erc20Transfers: [], txs: [nativeTx] }), {}).priority).toBeNull();
  });

  it("formats an NFT-only stream from nftTransfers", () => {
    const r = moralisSource.extract(event({ erc20Transfers: [], nftTransfers: [nftTransfer] }), {});
    expect(r.title).toBe("Unconfirmed: [0x1] SYMBOL #0 0x74f6…3582 → 0xe496…fe33");
    expect(r.message).toBe(
      [
        "- SYMBOL #0 0x74f6…3582 → 0xe496…fe33",
        "  tx 0x5ecd6b57593ab2f4f3e39fbb3318a3933e2cf9fdcf5b7ca671fb0fc2ce9dc4b5",
        "Block 18000000 (unconfirmed)",
      ].join("\n"),
    );
    expect(r.tags).toEqual(["moralis", "treasury", "0x1", "symbol", "unconfirmed"]);
  });

  it("shows the ERC1155 amount and counts mixed token and NFT transfers", () => {
    const erc1155 = { ...nftTransfer, tokenContractType: "ERC1155", tokenId: "5", amount: "3" };
    expect(moralisSource.extract(event({ erc20Transfers: [], nftTransfers: [erc1155] }), {}).title).toBe(
      "Unconfirmed: [0x1] 3x SYMBOL #5 0x74f6…3582 → 0xe496…fe33",
    );
    expect(moralisSource.extract(event({ nftTransfers: [nftTransfer] }), {}).title).toBe("Unconfirmed: [0x1] 2 token transfers");
  });

  it("formats native transactions with the raw wei value", () => {
    const r = moralisSource.extract(event({ erc20Transfers: [], txs: [nativeTx] }), {});
    expect(r.title).toBe("Unconfirmed: [0x1] 0x839d…0242 → 0x1111…0582");
    expect(r.message).toBe(
      [
        "- 0x839d…0242 → 0x1111…0582",
        "  tx 0xd68700a0e2abd9c041eb236812e4194bf91c8182a2b03065887ab0f33d5c2958",
        "Block 18000000 (unconfirmed)",
      ].join("\n"),
    );
    const paid = moralisSource.extract(event({ erc20Transfers: [], txs: [{ ...nativeTx, value: "11000000000000000" }] }), {});
    expect(paid.title).toBe("Unconfirmed: [0x1] 11000000000000000 wei 0x839d…0242 → 0x1111…0582");
    expect(moralisSource.extract(event({ erc20Transfers: [], txs: [nativeTx, nativeTx] }), {}).title).toBe(
      "Unconfirmed: [0x1] 2 transactions",
    );
  });

  it("counts contract events for log-only streams", () => {
    const r = moralisSource.extract(event({ erc20Transfers: [], logs: [{ transactionHash: "0x1" }] }), {});
    expect(r.title).toBe("Unconfirmed: [0x1] 1 contract event");
  });

  it("formats Bitcoin streams with outputs in BTC and the block height", () => {
    const r = moralisSource.extract(bitcoin, {});
    expect(r.title).toBe("Unconfirmed: [btc-mainnet] 3.13258866 BTC → bc1qex…0000");
    expect(r.message).toBe(["- 3.13258866 BTC → bc1qex…0000", "  tx abc123", "Block 832150 (unconfirmed)"].join("\n"));
    expect(r.tags).toEqual(["moralis", "btc", "btc-mainnet", "unconfirmed"]);
  });

  it("formats Solana streams by signature and slot", () => {
    const r = moralisSource.extract(solana, {});
    expect(r.title).toBe("Unconfirmed: [solana_mainnet] 1 transaction");
    expect(r.message).toBe(["- tx 5KtP...signature_base58", "Slot 410060994 (unconfirmed)"].join("\n"));
    const failed = moralisSource.extract({ ...solana, transactions: [{ ...solana.transactions[0], err: { InstructionError: [0, "Custom"] } }] }, {});
    expect(failed.message).toContain("- failed\n  tx 5KtP...signature_base58");
    expect(failed.priority).toBe(4);
    expect(r.priority).toBeNull();
  });

  it("marks the test webhook as a test", () => {
    const r = moralisSource.extract(testWebhook, {});
    expect(r.title).toBe("Moralis stream test webhook");
    expect(r.priority).toBe(1);
    expect(r.tags).toEqual(["moralis", "test"]);
  });

  it("does not throw on a malformed payload", () => {
    const bad = { streamId: "s", chainId: "0x1", confirmed: true, block: {}, erc20Transfers: [null, 5, "x"], tag: 7 };
    expect(moralisSource.detect(bad, {})).toBe(true);
    expect(() => moralisSource.extract(bad, {})).not.toThrow();
  });
});

describe("huge arrays", () => {
  it("does not overflow the call stack", () => {
    const erc20Transfers = Array.from({ length: 200_000 }, () => ({ tokenSymbol: "USDC" }));
    const body = { streamId: "s1", chainId: "0x1", confirmed: true, block: { number: "1" }, erc20Transfers };
    expect(moralisSource.extract(body, {}).tags).toEqual(["moralis", "0x1", "usdc", "confirmed"]);
  });
});
