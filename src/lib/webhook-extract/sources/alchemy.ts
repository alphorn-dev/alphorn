// Alchemy webhooks: https://www.alchemy.com/docs/reference/webhooks-overview
// Envelope { webhookId: "wh_...", id, createdAt, type, event }, signed with X-Alchemy-Signature.
// Types: ADDRESS_ACTIVITY (EVM, plus Bitcoin/Dogecoin/Stellar variants with their own
// activity shapes), NFT_ACTIVITY, GRAPHQL (custom webhooks). Older types (mined/dropped
// transaction) get the generic title.

import {
  fromBaseUnits,
  resolvePath,
  str,
  num,
  list,
  listTags,
  lines,
  lookup,
  tags,
  MAX_LIST_ITEMS,
  type AutoSource,
  type Body,
  type AutoResult,
} from "./util";

export function shortHex(value: string): string {
  return value.length > 12 ? `${value.slice(0, 6)}…${value.slice(-4)}` : value;
}

function tokenId(hex: string): string {
  // BigInt parsing is quadratic in the length: a hostile million-digit id costs real CPU.
  if (hex.length > 80) return shortHex(hex);
  try {
    return BigInt(hex).toString();
  } catch {
    // Not a valid hex/decimal string in an untrusted payload.
    return hex;
  }
}

// "10000 USDC", "NFT #7915", or the contract address when no symbol is known.
// Stellar activity sends `asset: { code }` and `value` as a decimal string.
function alchemyAmount(a: unknown): string {
  const asset =
    str(a, "asset") || str(a, "asset.code") || shortHex(str(a, "rawContract.address") || str(a, "contractAddress"));
  const nftId = str(a, "erc721TokenId");
  if (nftId) return `${asset} #${tokenId(nftId)}`;
  const erc1155 = list(a, "erc1155Metadata");
  if (erc1155.length > 0) {
    const ids = erc1155.slice(0, MAX_LIST_ITEMS).map((m) => `#${tokenId(str(m, "tokenId"))}`);
    if (erc1155.length > MAX_LIST_ITEMS) ids.push(`… and ${erc1155.length - MAX_LIST_ITEMS} more`);
    return `${asset} ${ids.join(", ")}`;
  }
  const value = num(a, "value") ?? str(a, "value");
  return value !== "" ? `${value} ${asset}` : asset;
}

// Bitcoin/Dogecoin activity amounts are integer strings in satoshi/koinu (8 decimals).
const UTXO_SYMBOLS: Record<string, string> = { BITCOIN: "BTC", DOGECOIN: "DOGE" };
const utxoSymbol = (network: string) => lookup(UTXO_SYMBOLS, network.split("_")[0]) ?? "";

// "incoming 0.00027654 BTC 3KMmeq…qtc8"; raw base units when the chain is unknown, no
// amount when netValue is not an integer (it would otherwise read as a wrong BTC amount).
function utxoTransfer(a: unknown, network: string): string {
  const symbol = utxoSymbol(network);
  const magnitude = fromBaseUnits(resolvePath(a, "netValue"), symbol ? 8 : 0)?.replace(/^-/, "");
  const amount = magnitude && (symbol ? `${magnitude} ${symbol}` : magnitude);
  return [str(a, "direction"), amount, shortHex(str(a, "address"))].filter(Boolean).join(" ");
}

function alchemy(body: Body): AutoResult {
  const type = str(body, "type");
  const network = str(body, "event.network");
  const baseTags = ["alchemy", type.toLowerCase(), network.toLowerCase()];

  if (type === "ADDRESS_ACTIVITY" || type === "NFT_ACTIVITY") {
    const activity = list(body, "event.activity");
    // Bitcoin/Dogecoin activity (txid + netValue per watched address) instead of from/to transfers.
    const utxo = activity.some((a) => str(a, "txid") !== "");
    // log.removed (EVM) / removed (UTXO chains): dropped in a chain reorg.
    const reorged = activity.some(
      (a) => resolvePath(a, "log.removed") === true || resolvePath(a, "removed") === true
    );
    const transfer = (a: unknown) =>
      utxo
        ? utxoTransfer(a, network)
        : `${alchemyAmount(a)} ${shortHex(str(a, "fromAddress"))} → ${shortHex(str(a, "toAddress"))}`;
    const hash = (a: unknown) => str(a, "hash") || str(a, "txHash") || str(a, "txid");
    const itemLines = activity.slice(0, MAX_LIST_ITEMS).map(
      (a) => `- ${transfer(a)}\n  tx ${hash(a)}`
    );
    if (activity.length > MAX_LIST_ITEMS) {
      itemLines.push(`… and ${activity.length - MAX_LIST_ITEMS} more`);
    }
    const summary =
      activity.length === 1 ? transfer(activity[0]) : `${activity.length} transfers`;
    return {
      title: `${reorged ? "Reorg: " : ""}[${network || "Alchemy"}] ${summary}`,
      message: lines(...itemLines),
      priority: reorged ? 4 : null,
      tags: tags(
        ...baseTags,
        utxo ? utxoSymbol(network).toLowerCase() : "",
        ...listTags(activity.map((a) => (str(a, "asset") || str(a, "asset.code")).toLowerCase()))
      ),
    };
  }

  if (type === "GRAPHQL") {
    const hashes = [
      ...new Set(
        list(body, "event.data.block.logs").map((l) => str(l, "transaction.hash")).filter(Boolean)
      ),
    ];
    return {
      title: `Alchemy custom webhook: ${hashes.length} transaction${hashes.length === 1 ? "" : "s"}`,
      message: lines(...hashes.slice(0, MAX_LIST_ITEMS).map((h) => `- tx ${h}`)),
      priority: null,
      tags: tags(...baseTags),
    };
  }

  return {
    title: `Alchemy: ${type.replace(/_/g, " ").toLowerCase()}`,
    message: "",
    priority: null,
    tags: tags(...baseTags),
  };
}

export const alchemySource: AutoSource = {
  id: "alchemy",
  detect: (body, headers) =>
    Boolean(headers["x-alchemy-signature"]) ||
    (str(body, "webhookId").startsWith("wh_") && typeof body.event === "object"),
  extract: (body) => alchemy(body),
};
