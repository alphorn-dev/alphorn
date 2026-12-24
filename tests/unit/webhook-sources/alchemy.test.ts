import { describe, it, expect } from "vitest";
import { alchemySource } from "@/lib/webhook-extract/sources/alchemy";
import { SOURCES } from "@/lib/webhook-extract/sources";
import { fromBaseUnits } from "@/lib/webhook-extract/sources/util";

// Address Activity example from https://www.alchemy.com/docs/reference/address-activity-webhook
const usdc = (extra: Record<string, unknown>) => ({
  blockNum: "0xdf34a3",
  erc721TokenId: null,
  erc1155Metadata: null,
  asset: "USDC",
  category: "token",
  rawContract: { address: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48", decimals: 6 },
  typeTraceAddress: null,
  ...extra,
});
const addressActivity = {
  webhookId: "wh_k63lg72rxda78gce",
  id: "whevt_vq499kv7elmlbp2v",
  createdAt: "2024-01-23T07:42:26.411977228Z",
  type: "ADDRESS_ACTIVITY",
  event: {
    network: "ETH_MAINNET",
    activity: [
      usdc({
        hash: "0x7a4a39da2a3fa1fc2ef88fd1eaea070286ed2aba21e0419dcfb6d5c5d9f02a72",
        fromAddress: "0x503828976d22510aad0201ac7ec88293211d23da",
        toAddress: "0xbe3f4b43db5eb49d1f48f53443b9abce45da3b79",
        value: 293.092129,
        rawContract: {
          rawValue: "0x0000000000000000000000000000000000000000000000000000000011783b21",
          address: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
          decimals: 6,
        },
        log: { logIndex: "0x6e", removed: false },
      }),
      usdc({
        hash: "0xc84eeeb72d2b23161fd93b088f304902cbd8b4510f1455a65fdac160e37b3173",
        fromAddress: "0x71660c4005ba85c37ccec55d0c4493e66fe775d3",
        toAddress: "0x7853b3736edba9d7ce681f2a90264307694f97f2",
        value: 2400,
        log: { logIndex: "0x74", removed: false },
      }),
    ],
  },
};

// NFT Activity example from https://www.alchemy.com/docs/reference/nft-activity-webhook
const nftActivity = {
  webhookId: "wh_5dzeea0ikdnzgq6w",
  id: "whexs_awxsragnkmh182tl",
  createdAt: "2024-05-31T21:38:13.912Z",
  type: "NFT_ACTIVITY",
  event: {
    network: "ETH_MAINNET",
    activity: [
      {
        fromAddress: "0x715af6b6c6e3aefb97f1f6811ce52db563b38896",
        toAddress: "0x29469395eaf6f95920e59f858042f0e28d98a20b",
        contractAddress: "0xbc4ca0eda7647a8ab7c2061c2e118a18a936f13d",
        blockNum: "0x1310fe1",
        hash: "0xe6385e8896aa5de1147f8d324ebeb79640f7a0e6fc87f3685d5e39a531f14ea4",
        erc721TokenId: "0x1eeb",
        category: "erc721",
        log: { logIndex: "0x9c", removed: false },
      },
    ],
  },
};

// Custom (GraphQL) webhook example from https://www.alchemy.com/docs/reference/custom-webhook
const custom = {
  webhookId: "wh_a55wfsvq5h8n8u3z",
  id: "whevt_rsdblc6zxi8a6ntl",
  createdAt: "2024-01-23T07:51:07.945953790Z",
  type: "GRAPHQL",
  event: {
    data: {
      block: {
        logs: [
          {
            transaction: {
              hash: "0x8a179038d909c1906fddf0a2d38e4d3ef76eba30c1c26f758451e3b69a64f5a6",
              index: 105,
              from: { address: "0xeeda051ab883d52923bc0951dd2edcbc7c0da597" },
              to: { address: "0xdafce4acc2703a24f29d1321adaadf5768f54642" },
              status: 1,
            },
          },
        ],
      },
    },
    sequenceNumber: "10000000000578619000",
  },
};

// Bitcoin Address Activity (beta) from https://www.alchemy.com/docs/reference/bitcoin-address-activity-webhook
const bitcoin = {
  webhookId: "wh_k2p9xw4mz7qv1ndt",
  id: "whevt_5tq8rmc2xwz0jh6b",
  createdAt: "2026-11-10T00:56:04.512Z",
  type: "ADDRESS_ACTIVITY",
  event: {
    network: "BITCOIN_MAINNET",
    source: "bitcoin-core",
    activity: [
      {
        address: "3KMmeqPeQcngyTehdfSwsGqvxfU7J7qtc8",
        txid: "bd5dff8db6e16d9fd823b0e03e7cfe680f7d67414ca1a7aca58c697da00cf6e2",
        blockHeight: 975230,
        blockHash: "0000000000000000000194f9d869aacbcc933214cf1e5eacadaf42aabe509da0",
        blockTimestamp: "2026-11-10T00:55:51Z",
        confirmations: 1,
        status: "confirmed",
        direction: "incoming",
        netValue: "27654",
        fee: "536",
        coinbase: false,
        inputs: [
          {
            address: "39tnEqBuDFPhvRVyB4DooenynzD5bXvv1f",
            value: "28190",
            prevTxid: "3dfeda50839a9aa10e0de6ec712e56958a7d1fa67e5a63a45d8d966a57138ae4",
            prevVout: 54,
          },
        ],
        outputs: [{ address: "3KMmeqPeQcngyTehdfSwsGqvxfU7J7qtc8", value: "27654", vout: 0, scriptType: "scripthash" }],
        removed: false,
      },
    ],
  },
};

// Dogecoin Address Activity (beta) from https://www.alchemy.com/docs/reference/dogecoin-address-activity-webhook
const dogecoin = {
  webhookId: "wh_7fd2qk9xn3vbm0ly",
  id: "whevt_c8w1zr6tpk4yq2hs",
  createdAt: "2026-11-09T15:43:12.508Z",
  type: "ADDRESS_ACTIVITY",
  event: {
    network: "DOGECOIN_MAINNET",
    source: "dogecoin-core",
    activity: [
      {
        address: "DLdSgSUbrdDEFLhtjwooK32Z4nzeywqzC4",
        txid: "669bf7d6ad940eaa03d66f17b631ca3f2652a2a796ea7ccdab4a37800d0e6545",
        blockHeight: 6450600,
        status: "confirmed",
        direction: "outgoing",
        netValue: "-21525700000",
        fee: "91200000",
        coinbase: false,
        removed: false,
      },
    ],
  },
};

// Stellar Address Activity from https://www.alchemy.com/docs/reference/stellar-address-activity-webhook
const stellar = {
  webhookId: "wh_3q7dxv1ka9mzp5eb",
  id: "whevt_h4rn02tcysjwqf8l",
  createdAt: "2026-07-15T12:04:31.882Z",
  type: "ADDRESS_ACTIVITY",
  event: {
    network: "STELLAR_MAINNET",
    source: "galexie",
    activity: [
      {
        fromAddress: "GCKVVHJM2OKNEU5TOHAHWCTZDGEO5NIGXTZ5QJXX4EGNBO7272B5HZDZ",
        toAddress: "GCM4SIVSMGRDRGI4GH7EMRWPKIAQHNIRVFVHPTBWNYGOUUPTFYI5Z252",
        ledgerSequence: 64912507,
        txHash: "a1b6c0d94e3f27ab5c8d10e4f7b93a62c5d8e1f40b7a5c9e8a2b4c6d8e1f3a2b",
        opIndex: 0,
        eventIndex: 0,
        category: "native",
        eventSubtype: "transfer",
        value: "125.0000000",
        asset: { type: "native", code: "XLM" },
        success: true,
        blockTimestamp: "2026-07-15T12:04:26Z",
      },
    ],
  },
};

describe("alchemySource", () => {
  it("detects Alchemy deliveries by header or envelope", () => {
    expect(alchemySource.detect({}, { "x-alchemy-signature": "abc" })).toBe(true);
    for (const body of [addressActivity, nftActivity, custom, bitcoin, dogecoin, stellar]) {
      expect(alchemySource.detect(body, {})).toBe(true);
      expect(SOURCES.find((s) => s.detect(body, {}))?.id).toBe("alchemy");
    }
  });

  it("does not claim other web3 or look-alike payloads", () => {
    const others = [
      { type: "INSERT", table: "orders", schema: "public", record: { id: 1 }, old_record: null },
      { object: "event", type: "charge.succeeded", data: { object: {} } },
      { object: "event", id: "evt_1", type: "response.completed", data: { id: "resp_1" } },
      { event_id: "evt_1", event_type: "transaction.completed", notification_id: "ntf_1", data: {} },
      { type: "PENDING_MULTISIG_TRANSACTION", address: "0x5afe3855358e112b5647b952709e6165e1c1eeee", safeTxHash: "0xabc", chainId: "1" },
      { streamId: "s1", chainId: "0x1", confirmed: true, block: { number: "1" }, erc20Transfers: [], txs: [] },
      { id: "evt_1a2b3c4d5e6f", type: "onchain.activity.detected", createdAt: "2025-10-08T13:58:38.681893Z", data: {} },
      { eventID: "evt_1", eventType: "payments.transfers.failed", timestamp: "2025-01-01T00:00:00Z", data: {} },
    ];
    for (const body of others) expect(alchemySource.detect(body, {})).toBe(false);
  });

  it("formats several token transfers", () => {
    const r = alchemySource.extract(addressActivity, {});
    expect(r.title).toBe("[ETH_MAINNET] 2 transfers");
    expect(r.message).toBe(
      [
        "- 293.092129 USDC 0x5038…23da → 0xbe3f…3b79",
        "  tx 0x7a4a39da2a3fa1fc2ef88fd1eaea070286ed2aba21e0419dcfb6d5c5d9f02a72",
        "- 2400 USDC 0x7166…75d3 → 0x7853…97f2",
        "  tx 0xc84eeeb72d2b23161fd93b088f304902cbd8b4510f1455a65fdac160e37b3173",
      ].join("\n"),
    );
    expect(r.priority).toBeNull();
    expect(r.tags).toEqual(["alchemy", "address_activity", "eth_mainnet", "usdc"]);
  });

  it("formats a single NFT transfer with a decimal token id", () => {
    const r = alchemySource.extract(nftActivity, {});
    expect(r.title).toBe("[ETH_MAINNET] 0xbc4c…f13d #7915 0x715a…8896 → 0x2946…a20b");
    expect(r.tags).toEqual(["alchemy", "nft_activity", "eth_mainnet"]);
  });

  it("flags transfers removed by a reorg", () => {
    const reorged = structuredClone(nftActivity);
    reorged.event.activity[0].log.removed = true;
    const r = alchemySource.extract(reorged, {});
    expect(r.title).toBe("Reorg: [ETH_MAINNET] 0xbc4c…f13d #7915 0x715a…8896 → 0x2946…a20b");
    expect(r.priority).toBe(4);
  });

  it("lists custom webhook transactions", () => {
    const r = alchemySource.extract(custom, {});
    expect(r.title).toBe("Alchemy custom webhook: 1 transaction");
    expect(r.message).toBe("- tx 0x8a179038d909c1906fddf0a2d38e4d3ef76eba30c1c26f758451e3b69a64f5a6");
    expect(r.tags).toEqual(["alchemy", "graphql"]);
  });

  it("formats Bitcoin activity in BTC without float math", () => {
    const r = alchemySource.extract(bitcoin, {});
    expect(r.title).toBe("[BITCOIN_MAINNET] incoming 0.00027654 BTC 3KMmeq…qtc8");
    expect(r.message).toBe(
      "- incoming 0.00027654 BTC 3KMmeq…qtc8\n  tx bd5dff8db6e16d9fd823b0e03e7cfe680f7d67414ca1a7aca58c697da00cf6e2",
    );
    expect(r.priority).toBeNull();
    expect(r.tags).toEqual(["alchemy", "address_activity", "bitcoin_mainnet", "btc"]);
  });

  it("never shows a non-integer netValue as a BTC amount, and accepts a numeric one", () => {
    const title = (netValue: unknown) => {
      const body = structuredClone(bitcoin);
      Object.assign(body.event.activity[0], { netValue });
      return alchemySource.extract(body, {}).title;
    };
    for (const bad of ["1.5", "1e3", "abc", "", undefined]) {
      expect(title(bad)).toBe("[BITCOIN_MAINNET] incoming 3KMmeq…qtc8");
    }
    expect(title(27654)).toBe("[BITCOIN_MAINNET] incoming 0.00027654 BTC 3KMmeq…qtc8");
    expect(title("0000000012345")).toBe("[BITCOIN_MAINNET] incoming 0.00012345 BTC 3KMmeq…qtc8");
  });

  it("does not convert very long token ids and bounds the ERC1155 list", () => {
    const long = `0x${"f".repeat(100)}`;
    const nft = (activity: Record<string, unknown>) =>
      alchemySource.extract({ ...nftActivity, event: { ...nftActivity.event, activity: [{ ...nftActivity.event.activity[0], ...activity }] } }, {}).title;
    expect(nft({ erc721TokenId: long })).toBe("[ETH_MAINNET] 0xbc4c…f13d #0xffff…ffff 0x715a…8896 → 0x2946…a20b");
    const many = Array.from({ length: 15 }, (_, i) => ({ tokenId: `0x${i.toString(16)}`, value: "0x1" }));
    const title = nft({ erc721TokenId: null, erc1155Metadata: many });
    expect(title).toContain("#9, … and 5 more");
    expect(title).not.toContain("#10");
  });

  it("formats outgoing Dogecoin activity and flags removed (reorged) entries", () => {
    expect(alchemySource.extract(dogecoin, {}).title).toBe("[DOGECOIN_MAINNET] outgoing 215.257 DOGE DLdSgS…qzC4");
    const removed = structuredClone(dogecoin);
    Object.assign(removed.event.activity[0], { status: "removed", removed: true });
    const r = alchemySource.extract(removed, {});
    expect(r.title).toBe("Reorg: [DOGECOIN_MAINNET] outgoing 215.257 DOGE DLdSgS…qzC4");
    expect(r.priority).toBe(4);
  });

  it("formats Stellar activity with the asset code and tx hash", () => {
    const r = alchemySource.extract(stellar, {});
    expect(r.title).toBe("[STELLAR_MAINNET] 125.0000000 XLM GCKVVH…HZDZ → GCM4SI…Z252");
    expect(r.message).toBe(
      "- 125.0000000 XLM GCKVVH…HZDZ → GCM4SI…Z252\n  tx a1b6c0d94e3f27ab5c8d10e4f7b93a62c5d8e1f40b7a5c9e8a2b4c6d8e1f3a2b",
    );
    expect(r.tags).toEqual(["alchemy", "address_activity", "stellar_mainnet", "xlm"]);
  });

  it("falls back to a readable type for other webhook types", () => {
    const r = alchemySource.extract({ webhookId: "wh_x", type: "MINED_TRANSACTION", event: {} }, {});
    expect(r.title).toBe("Alchemy: mined transaction");
  });

  it("does not throw on a malformed payload", () => {
    const bad = { webhookId: "wh_x", type: "ADDRESS_ACTIVITY", event: { activity: [null, 5, { netValue: 7, asset: [] }] } };
    expect(() => alchemySource.extract(bad, {})).not.toThrow();
  });
});

describe("fromBaseUnits", () => {
  it("shifts digit strings exactly", () => {
    expect(fromBaseUnits("27654", 8)).toBe("0.00027654");
    expect(fromBaseUnits("0000000012345", 8)).toBe("0.00012345");
    expect(fromBaseUnits("1500000000000000000000", 18)).toBe("1500");
    expect(fromBaseUnits("123456789012345678901234567890", 18)).toBe("123456789012.34567890123456789");
    expect(fromBaseUnits("-21525700000", 8)).toBe("-215.257");
    expect(fromBaseUnits("+5", 0)).toBe("5");
    expect(fromBaseUnits("007", 0)).toBe("7");
    expect(fromBaseUnits("0", 18)).toBe("0");
    expect(fromBaseUnits("-0", 6)).toBe("0");
  });

  it("accepts safe integers and digit-string decimals", () => {
    expect(fromBaseUnits(27654, 8)).toBe("0.00027654");
    expect(fromBaseUnits("1500000", "6")).toBe("1.5");
  });

  it("refuses anything that is not exact", () => {
    for (const raw of ["1.5", "1e3", "abc", "", " 1", "--1", "0x10", 1.5, 2 ** 53, 1e21, null, undefined, {}]) {
      expect(fromBaseUnits(raw, 8)).toBeNull();
    }
    for (const decimals of [-1, 37, 1.5, Number.NaN, "", "1e1", "-1", " 6", null]) {
      expect(fromBaseUnits("1", decimals)).toBeNull();
    }
    expect(fromBaseUnits("1", 36)).toBe(`0.${"0".repeat(35)}1`);
  });
});

describe("huge arrays", () => {
  it("does not overflow the call stack, and still tags every distinct asset", () => {
    const activity = Array.from({ length: 200_000 }, (_, i) => ({ asset: i === 150_000 ? "WETH" : "USDC" }));
    const body = { webhookId: "wh_1", type: "ADDRESS_ACTIVITY", event: { network: "ETH_MAINNET", activity } };
    expect(alchemySource.extract(body, {}).tags).toEqual(["alchemy", "address_activity", "eth_mainnet", "usdc", "weth"]);
  });
});
