// Moralis Streams: https://docs.moralis.com/streams/webhooks/webhook-payloads.md
// Body { confirmed, chainId, streamId, tag, retries, block, logs, txs, txsInternal,
// erc20Transfers, erc20Approvals, nftTransfers, nftApprovals }; Bitcoin and Solana streams
// share the envelope with other arrays (Solana: `transactions`). The only header is the
// generic `x-signature`, so detection is by shape. A test webhook with empty identifiers
// and arrays is sent when a stream is created or updated
// (https://docs.moralis.com/streams/webhooks/test-webhooks.md).

import { shortHex } from "./alchemy";
import {
  fromBaseUnits,
  list,
  listTags,
  lines,
  num,
  resolvePath,
  str,
  tags,
  MAX_LIST_ITEMS,
  type AutoResult,
  type AutoSource,
  type Body,
} from "./util";

// valueWithDecimals is Moralis' own formatted amount (a string in IERC20Metadata of
// @moralisweb3/streams-typings, a number in its Aptos types); without it the value is shifted
// by tokenDecimals, and without those the raw base units are marked as such.
function amount(t: unknown): string {
  const symbol = str(t, "tokenSymbol") || shortHex(str(t, "contract"));
  const formatted =
    str(t, "valueWithDecimals") ||
    String(num(t, "valueWithDecimals") ?? "") ||
    fromBaseUnits(resolvePath(t, "value"), resolvePath(t, "tokenDecimals"));
  if (formatted) return [formatted, symbol].filter(Boolean).join(" ");
  const raw = str(t, "value");
  return raw ? `${raw} (raw units${symbol ? `, ${symbol}` : ""})` : symbol;
}

// "SYMBOL #7" for ERC721, "3x SYMBOL #5" for an ERC1155 transfer of several copies.
function nftAmount(t: unknown): string {
  const count = str(t, "amount");
  const name = str(t, "tokenSymbol") || shortHex(str(t, "contract"));
  return `${count && count !== "1" ? `${count}x ` : ""}${name} #${str(t, "tokenId")}`;
}

const fromTo = (from: string, to: string) => `${shortHex(from)} → ${shortHex(to)}`;
const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

// One line per matched item: what happened plus the transaction it belongs to.
interface Item {
  text: string;
  tx: string;
  failed?: boolean;
}

// Token transfers first; native transactions (EVM `txs` with `hash`, Bitcoin `txs` with
// `txid`, Solana `transactions`) only when a stream matched no token transfer.
function items(body: Body): { items: Item[]; noun: string } {
  const transfers = [
    ...list(body, "erc20Transfers").map((t) => ({
      text: `${amount(t)} ${fromTo(str(t, "from"), str(t, "to"))}`,
      tx: str(t, "transactionHash"),
    })),
    ...list(body, "nftTransfers").map((t) => ({
      text: `${nftAmount(t)} ${fromTo(str(t, "from"), str(t, "to"))}`,
      tx: str(t, "transactionHash"),
    })),
  ];
  if (transfers.length > 0) return { items: transfers, noun: "token transfer" };

  const txs = [
    // EVM value is in wei and Moralis sends no formatted variant: shown raw, never float-converted.
    ...list(body, "txs")
      .filter((t) => str(t, "hash") !== "")
      .map((t) => {
        const value = str(t, "value");
        // receiptStatus "0": the transaction was mined but reverted.
        const failed = str(t, "receiptStatus") === "0" || num(t, "receiptStatus") === 0;
        return {
          text: `${failed ? "failed " : ""}${value && value !== "0" ? `${value} wei ` : ""}${fromTo(str(t, "fromAddress"), str(t, "toAddress"))}`,
          tx: str(t, "hash"),
          failed,
        };
      }),
    // Bitcoin vout values are already in BTC (decimal numbers), per the docs.
    ...list(body, "txs")
      .filter((t) => str(t, "txid") !== "")
      .map((t) => ({
        text: list(t, "vout")
          .slice(0, MAX_LIST_ITEMS)
          .map((o) => `${num(o, "value") ?? "?"} BTC → ${shortHex(str(o, "scriptPubKey.address")) || "?"}`)
          .join(", "),
        tx: str(t, "txid"),
      })),
    ...list(body, "transactions").map((t) => {
      const err = resolvePath(t, "err");
      const failed = err !== null && err !== undefined;
      return { text: failed ? "failed" : "", tx: str(t, "signature"), failed };
    }),
  ];
  return { items: txs, noun: "transaction" };
}

function moralis(body: Body): AutoResult {
  if (str(body, "streamId") === "") {
    return { title: "Moralis stream test webhook", message: "", priority: 1, tags: ["moralis", "test"] };
  }

  const chain = str(body, "chainId");
  const confirmed = resolvePath(body, "confirmed") === true;
  const { items: matched, noun } = items(body);
  const itemLines = matched
    .slice(0, MAX_LIST_ITEMS)
    .map((i) => (i.text ? `- ${i.text}\n  tx ${i.tx}` : `- tx ${i.tx}`));
  if (matched.length > MAX_LIST_ITEMS) itemLines.push(`… and ${matched.length - MAX_LIST_ITEMS} more`);

  const logs = list(body, "logs").length;
  const summary =
    matched.length === 1 && matched[0].text
      ? matched[0].text
      : matched.length > 0
        ? plural(matched.length, noun)
        : logs > 0
          ? plural(logs, "contract event")
          : plural(0, "transaction");
  // EVM block.number and Solana block.slot are strings, Bitcoin block.height a number.
  const slot = str(body, "block.slot");
  const block = str(body, "block.number") || String(num(body, "block.height") ?? "");
  const position = slot ? `Slot ${slot}` : block && `Block ${block}`;
  const tokens = [...list(body, "erc20Transfers"), ...list(body, "nftTransfers")];

  // Moralis delivers every match twice (unconfirmed, then confirmed): tell the pair apart.
  return {
    title: `${confirmed ? "" : "Unconfirmed: "}[${chain || "Moralis"}] ${summary}`,
    message: lines(...itemLines, position && `${position} (${confirmed ? "confirmed" : "unconfirmed"})`),
    priority: matched.some((i) => i.failed) ? 4 : null,
    tags: tags(
      "moralis",
      str(body, "tag"),
      chain.toLowerCase(),
      ...listTags(tokens.map((t) => str(t, "tokenSymbol").toLowerCase())),
      confirmed ? "confirmed" : "unconfirmed",
      tokens.some((t) => resolvePath(t, "possibleSpam") === true) ? "spam" : "",
    ),
  };
}

export const moralisSource: AutoSource = {
  id: "moralis",
  detect: (body) =>
    typeof body.streamId === "string" &&
    typeof body.chainId === "string" &&
    typeof body.confirmed === "boolean" &&
    typeof body.block === "object" &&
    body.block !== null,
  extract: (body) => moralis(body),
};
