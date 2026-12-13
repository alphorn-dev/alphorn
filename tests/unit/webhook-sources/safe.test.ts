import { describe, it, expect } from "vitest";
import { safeSource } from "@/lib/webhook-extract/sources/safe";

// Payload shapes from the Transaction Service events doc, which the Safe Events Service
// delivers unchanged: https://github.com/safe-global/safe-transaction-service/blob/main/docs/events.md
const SAFE = "0x5afe3855358e112b5647b952709e6165e1c1eeee";
const pending = {
  timestamp: 1765000000,
  address: SAFE,
  type: "PENDING_MULTISIG_TRANSACTION",
  safeTxHash: "0x8b1b6b6c5f5c7d4f0d0c7a9d0a3ab5e0d1f5e7b2c1d0e9f8a7b6c5d4e3f2a1b0",
  to: "0xe496601436da37a045d8e88bbd6b2c2e17d8fe33",
  data: null,
  chainId: "1",
};
const headers = { "x-delivery-id": "4f0c7d5e-0000-4000-8000-000000000001" };

describe("safeSource", () => {
  it("detects Safe events by type and chain id", () => {
    expect(safeSource.detect(pending, headers)).toBe(true);
    expect(safeSource.detect({ type: "REORG_DETECTED", blockNumber: 123, chainId: "1" }, {})).toBe(true);
    expect(safeSource.detect({ ...pending, chainId: undefined }, {})).toBe(false);
    expect(safeSource.detect({ type: "constructor", address: SAFE, chainId: "1" }, {})).toBe(false);
  });

  it("does not claim Alchemy or Supabase payloads", () => {
    expect(
      safeSource.detect({ webhookId: "wh_test", type: "ADDRESS_ACTIVITY", event: { network: "ETH_MAINNET", activity: [] } }, {}),
    ).toBe(false);
    expect(safeSource.detect({ type: "INSERT", table: "orders", schema: "public", record: { id: 1 } }, {})).toBe(false);
  });

  it("formats a pending transaction", () => {
    const r = safeSource.extract(pending, headers);
    expect(r.title).toBe("Safe 0x5afe…eeee: transaction awaiting confirmation");
    expect(r.message).toBe(
      [
        `Safe ${SAFE}`,
        "safeTxHash 0x8b1b6b6c5f5c7d4f0d0c7a9d0a3ab5e0d1f5e7b2c1d0e9f8a7b6c5d4e3f2a1b0",
        "To 0xe496601436da37a045d8e88bbd6b2c2e17d8fe33",
      ].join("\n"),
    );
    expect(r.priority).toBeNull();
    expect(r.tags).toEqual(["safe", "pending_multisig_transaction", "chain:1"]);
  });

  it("flags a failed execution", () => {
    const executed = {
      address: SAFE,
      type: "EXECUTED_MULTISIG_TRANSACTION",
      safeTxHash: pending.safeTxHash,
      to: pending.to,
      data: null,
      isFailed: true,
      txHash: "0x1642a3b9b39e63d7fe571e7c22b80a5b059d2647fe4866d3f7105630f822d833",
      executor: "0x0a46413965858a6ac4ed5184d7643dc055a4fea3",
      chainId: "1",
    };
    expect(safeSource.extract(executed, {})).toMatchObject({
      title: "Safe 0x5afe…eeee: transaction failed",
      priority: 4,
    });
    expect(safeSource.extract({ ...executed, isFailed: false }, {})).toMatchObject({
      title: "Safe 0x5afe…eeee: transaction executed",
      priority: null,
    });
  });

  it("flags configuration changes", () => {
    const r = safeSource.extract(
      {
        timestamp: 1765000000,
        address: SAFE,
        type: "SAFE_CONFIG_UPDATED",
        txHash: "0x1642a3b9b39e63d7fe571e7c22b80a5b059d2647fe4866d3f7105630f822d833",
        change: "ADDED_OWNER",
        data: { owner: "0x0a46413965858a6ac4ed5184d7643dc055a4fea3" },
        status: { owners: [], threshold: "2", nonce: "5" },
        chainId: "100",
      },
      {},
    );
    expect(r.title).toBe("Safe 0x5afe…eeee: owner added");
    expect(r.message).toContain("Owner 0x0a46413965858a6ac4ed5184d7643dc055a4fea3");
    expect(r.message).toContain("Threshold 2");
    expect(r.priority).toBe(4);
    expect(r.tags).toEqual(["safe", "safe_config_updated", "chain:100", "added_owner"]);
  });

  it("formats an incoming token transfer with the raw value", () => {
    const r = safeSource.extract(
      {
        timestamp: 1765000000,
        id: "e1642a3b9132",
        address: SAFE,
        type: "INCOMING_TOKEN",
        tokenAddress: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
        txHash: "0x1642a3b9b39e63d7fe571e7c22b80a5b059d2647fe4866d3f7105630f822d833",
        value: "24875000",
        trusted: true,
        chainId: "8453",
      },
      {},
    );
    expect(r.title).toBe("Safe 0x5afe…eeee: incoming token transfer");
    expect(r.message).toContain("Value 24875000 (token 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913)");
    expect(r.priority).toBeNull();
  });

  it("formats native transfers in whole units of the chain's native currency", () => {
    const value = (type: string, v: unknown) =>
      safeSource.extract({ address: SAFE, type, txHash: "0x1", value: v, chainId: "100" }, {}).message;
    expect(value("INCOMING_ETHER", "1000000000000000000")).toContain("Value 1 (native currency)");
    expect(value("OUTGOING_ETHER", "1500000000000000")).toContain("Value 0.0015 (native currency)");
    expect(value("OUTGOING_ETHER", "abc")).toContain("Value abc");
    expect(value("OUTGOING_ETHER", "abc")).not.toContain("native currency");
  });

  it("flags reorgs, which have no Safe address", () => {
    const r = safeSource.extract({ type: "REORG_DETECTED", blockNumber: 123, chainId: "1" }, {});
    expect(r.title).toBe("Safe: reorg detected on chain 1");
    expect(r.message).toBe("Block 123");
    expect(r.priority).toBe(4);
  });

  it("does not throw on a malformed payload", () => {
    const bad = { type: "SAFE_CONFIG_UPDATED", address: 5, chainId: "1", data: "x", status: null };
    expect(safeSource.detect(bad, {})).toBe(true);
    expect(() => safeSource.extract(bad, {})).not.toThrow();
  });
});
