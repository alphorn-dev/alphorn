import { describe, it, expect } from "vitest";
import { heliusSource } from "@/lib/webhook-extract/sources/helius";
import { SOURCES } from "@/lib/webhook-extract/sources";

// Helius POSTs an array of transactions; the receiver hands each element to the source.

// Enhanced item from the "Event Payload Example" of https://www.helius.dev/docs/webhooks
// (accountData shortened to two of its entries).
const enhanced = {
  accountData: [
    { account: "CKs1E69a2e9TmH4mKKLrXFF8kD3ZnwKjoEuXa6sz9WqX", nativeBalanceChange: -72938049280, tokenBalanceChanges: [] },
    { account: "NTYeYJ1wr4bpM5xo6zx5En44SvJFAd35zTxxNoERYqd", nativeBalanceChange: 0, tokenBalanceChanges: [] },
  ],
  description:
    "5DxD5ViWjvRZEkxQEaJHZw2sBsso6xoXx3wGFNKgXUzE sold Fox #7637 to CKs1E69a2e9TmH4mKKLrXFF8kD3ZnwKjoEuXa6sz9WqX for 72 SOL on MAGIC_EDEN.",
  events: {
    nft: {
      amount: 72000000000,
      buyer: "CKs1E69a2e9TmH4mKKLrXFF8kD3ZnwKjoEuXa6sz9WqX",
      fee: 10000,
      nfts: [{ mint: "FdsNQE5EeCe57tbEYCRV1JwW5dzNCof7MUTaGWhmzYqu", tokenStandard: "NonFungible" }],
      saleType: "INSTANT_SALE",
      seller: "5DxD5ViWjvRZEkxQEaJHZw2sBsso6xoXx3wGFNKgXUzE",
      signature: "5nNtjezQMYBHvgSQmoRmJPiXGsPAWmJPoGSa64xanqrauogiVzFyGQhKeFataHGXq51jR2hjbzNTkPUpP787HAmL",
      slot: 171942732,
      source: "MAGIC_EDEN",
      timestamp: 1673445241,
      type: "NFT_SALE",
    },
  },
  fee: 10000,
  feePayer: "CKs1E69a2e9TmH4mKKLrXFF8kD3ZnwKjoEuXa6sz9WqX",
  nativeTransfers: [
    { amount: 72936000000, fromUserAccount: "CKs1E69a2e9TmH4mKKLrXFF8kD3ZnwKjoEuXa6sz9WqX", toUserAccount: "AAaTGaA3uVqikfVEwoSG7EwkCb4bBDsMEyueiVUS5CaU" },
    { amount: 2011440, fromUserAccount: "CKs1E69a2e9TmH4mKKLrXFF8kD3ZnwKjoEuXa6sz9WqX", toUserAccount: "D8TxfGwdu9MiNMoJmUoC9wQfNfNT7Lnm6DzifQHRTy6B" },
    { amount: 71856000000, fromUserAccount: "AAaTGaA3uVqikfVEwoSG7EwkCb4bBDsMEyueiVUS5CaU", toUserAccount: "5DxD5ViWjvRZEkxQEaJHZw2sBsso6xoXx3wGFNKgXUzE" },
    { amount: 1080000000, fromUserAccount: "AAaTGaA3uVqikfVEwoSG7EwkCb4bBDsMEyueiVUS5CaU", toUserAccount: "rFqFJ9g7TGBD8Ed7TPDnvGKZ5pWLPDyxLcvcH2eRCtt" },
    { amount: 2039280, fromUserAccount: "CKs1E69a2e9TmH4mKKLrXFF8kD3ZnwKjoEuXa6sz9WqX", toUserAccount: "DTYuh7gAGGZg2okM7hdFfU1yMY9LUemCiPyD5Z5GCs6Z" },
  ],
  signature: "5nNtjezQMYBHvgSQmoRmJPiXGsPAWmJPoGSa64xanqrauogiVzFyGQhKeFataHGXq51jR2hjbzNTkPUpP787HAmL",
  slot: 171942732,
  source: "MAGIC_EDEN",
  timestamp: 1673445241,
  tokenTransfers: [
    {
      fromTokenAccount: "25DTUAd1roBFoUQaxJQByL6Qy2cKQCBp4bK9sgfy9UiM",
      fromUserAccount: "1BWutmTvYPwDtmw9abTkS4Ssr8no61spGAvW1X6NDix",
      mint: "FdsNQE5EeCe57tbEYCRV1JwW5dzNCof7MUTaGWhmzYqu",
      toTokenAccount: "DTYuh7gAGGZg2okM7hdFfU1yMY9LUemCiPyD5Z5GCs6Z",
      toUserAccount: "CKs1E69a2e9TmH4mKKLrXFF8kD3ZnwKjoEuXa6sz9WqX",
      tokenAmount: 1,
      tokenStandard: "NonFungible",
    },
  ],
  type: "NFT_SALE",
};

// Raw item from the same page (innerInstructions, logMessages, balances and instructions shortened).
const raw = {
  blockTime: 1673445241,
  indexWithinBlock: 2557,
  meta: {
    err: null,
    fee: 10000,
    innerInstructions: [],
    loadedAddresses: { readonly: [], writable: [] },
    logMessages: ["Program M2mx93ekt1fmXSVkTrUL9xVFHkmME8HTUi5Cyc5aF7K invoke [1]"],
    postBalances: [371980779080],
    postTokenBalances: [],
    preBalances: [444918828360],
    preTokenBalances: [],
    rewards: [],
  },
  slot: 171942732,
  transaction: {
    message: {
      accountKeys: ["CKs1E69a2e9TmH4mKKLrXFF8kD3ZnwKjoEuXa6sz9WqX"],
      addressTableLookups: null,
      header: { numReadonlySignedAccounts: 1, numReadonlyUnsignedAccounts: 9, numRequiredSignatures: 2 },
      instructions: [],
      recentBlockhash: "3NRncb7FJuDruQjMDxnHvJBQkvkHa7KSUBqBsxG21roZ",
    },
    signatures: [
      "5nNtjezQMYBHvgSQmoRmJPiXGsPAWmJPoGSa64xanqrauogiVzFyGQhKeFataHGXq51jR2hjbzNTkPUpP787HAmL",
      "4dWBkbLHGvU2jw9Sjj6YETtKfaVKAAN1M8aWzXRNC4aHBckUzM73n3FddNbWTtfUvkU2vFRQ7bKHMwKZQ5dGy1iH",
    ],
  },
};

// Failure shape `{ InstructionError: [index, { Custom: code }] }` from TransactionError in
// helius-labs/helius-rust-sdk src/types/enhanced_transaction_types.rs (same shape as Solana RPC `meta.err`).
const err = { InstructionError: [0, { Custom: 1 }] };

const SIG = "5nNtjezQMYBHvgSQmoRmJPiXGsPAWmJPoGSa64xanqrauogiVzFyGQhKeFataHGXq51jR2hjbzNTkPUpP787HAmL";
const auth = { authorization: "my-secret", "content-type": "application/json" };

describe("heliusSource", () => {
  it("detects enhanced and raw items by shape", () => {
    expect(heliusSource.detect(enhanced, auth)).toBe(true);
    expect(heliusSource.detect(raw, auth)).toBe(true);
    expect(heliusSource.detect({ ...raw, meta: { ...raw.meta, err } }, {})).toBe(true);
    // No other registered source claims them.
    for (const body of [enhanced, raw]) {
      expect(SOURCES.filter((s) => s.id !== "helius").find((s) => s.detect(body, auth))).toBeUndefined();
    }
  });

  it("does not claim other payloads", () => {
    const others: [Record<string, unknown>, Record<string, string>][] = [
      // Moralis Solana stream
      [{ streamId: "s1", chainId: "solana_mainnet", confirmed: false, block: { slot: "410060994" }, transactions: [{ signature: "5KtP", err: null }] }, {}],
      [{ webhookId: "wh_test", type: "ADDRESS_ACTIVITY", event: { network: "SOLANA_MAINNET", activity: [] } }, {}],
      [{ type: "INSERT", table: "orders", schema: "public", record: { id: 1 }, old_record: null }, {}],
      [{ id: "e1", event_type: "ALERT", alert_id: "a1", transaction: { hash: "0xabc", network: "1" } }, { "x-tenderly-signature": "abc" }],
      [{ type: "PENDING_MULTISIG_TRANSACTION", address: "0x5afe3855358e112b5647b952709e6165e1c1eeee", safeTxHash: "0xabc", chainId: "1" }, {}],
      // Enhanced without accountData, raw with a string slot.
      [{ signature: SIG, feePayer: "x", type: "TRANSFER" }, {}],
      [{ ...raw, slot: "171942732" }, {}],
    ];
    for (const [body, headers] of others) expect(heliusSource.detect(body, headers)).toBe(false);
  });

  it("formats an enhanced transaction", () => {
    const r = heliusSource.extract(enhanced, auth);
    expect(r.title).toBe(enhanced.description);
    expect(r.message).toBe(
      [
        "- 72936000000 lamports CKs1E6…9WqX → AAaTGa…5CaU",
        "- 2011440 lamports CKs1E6…9WqX → D8TxfG…Ty6B",
        "- 71856000000 lamports AAaTGa…5CaU → 5DxD5V…XUzE",
        "- 1080000000 lamports AAaTGa…5CaU → rFqFJ9…RCtt",
        "- 2039280 lamports CKs1E6…9WqX → DTYuh7…Cs6Z",
        "- 1 FdsNQE…zYqu 1BWutm…NDix → CKs1E6…9WqX",
        `Signature ${SIG}`,
        "Slot 171942732",
      ].join("\n"),
    );
    expect(r.priority).toBeNull();
    expect(r.tags).toEqual(["helius", "nft_sale", "magic_eden"]);
  });

  it("falls back to type and source without a description", () => {
    expect(heliusSource.extract({ ...enhanced, description: "" }, {}).title).toBe("NFT SALE via MAGIC EDEN");
    expect(heliusSource.extract({ ...enhanced, description: "", source: "" }, {}).title).toBe("NFT SALE");
  });

  it("flags a failed enhanced transaction", () => {
    const r = heliusSource.extract({ ...enhanced, transactionError: err }, {});
    expect(r.title).toBe(`Failed: ${enhanced.description}`);
    expect(heliusSource.extract({ ...enhanced, description: "", transactionError: err }, {}).title).toBe(
      "Failed: NFT SALE via MAGIC EDEN",
    );
    expect(r.priority).toBe(4);
    expect(r.message).toContain('Error {"InstructionError":[0,{"Custom":1}]}');
    expect(heliusSource.extract({ ...enhanced, transactionError: null }, {}).priority).toBeNull();
  });

  it("formats a raw transaction", () => {
    const r = heliusSource.extract(raw, auth);
    expect(r.title).toBe("Solana transaction 5nNtje…HAmL");
    expect(r.message).toBe([`Signature ${SIG}`, "Slot 171942732"].join("\n"));
    expect(r.priority).toBeNull();
    expect(r.tags).toEqual(["helius"]);
  });

  it("flags a failed raw transaction", () => {
    const r = heliusSource.extract({ ...raw, meta: { ...raw.meta, err } }, {});
    expect(r.title).toBe("Failed Solana transaction 5nNtje…HAmL");
    expect(r.message).toBe([`Signature ${SIG}`, "Slot 171942732", 'Error {"InstructionError":[0,{"Custom":1}]}'].join("\n"));
    expect(r.priority).toBe(4);
  });

  it("does not throw on malformed payloads", () => {
    const bad = {
      signature: SIG,
      feePayer: "x",
      type: "constructor",
      accountData: [],
      description: 5,
      source: { a: 1 },
      nativeTransfers: "nope",
      tokenTransfers: [null, 5, { tokenAmount: { x: 1 } }],
      slot: "x",
    };
    expect(heliusSource.detect(bad, {})).toBe(true);
    const r = heliusSource.extract(bad, {});
    expect(r.title).toBe("constructor");
    expect(`${r.title} ${r.message}`).not.toMatch(/undefined|null|\[object Object\]|NaN/);
    const rawBad = { transaction: { signatures: [1] }, meta: { err: "boom" }, slot: 1 };
    expect(heliusSource.detect(rawBad, {})).toBe(true);
    expect(heliusSource.extract(rawBad, {}).title).toBe("Failed Solana transaction");
  });
});
