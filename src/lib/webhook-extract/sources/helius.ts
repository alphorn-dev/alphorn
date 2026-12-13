// Helius webhooks (Solana): https://www.helius.dev/docs/webhooks
// Helius POSTs a JSON array of transactions; the receiver hands each element to the source.
// Enhanced items: { description, type, source, signature, feePayer, fee, slot, timestamp,
// nativeTransfers, tokenTransfers, accountData, events, transactionError } (EnhancedTransaction
// in helius-labs/helius-sdk src/enhanced/types.ts and helius-rust-sdk enhanced_transaction_types.rs).
// Raw items: Solana RPC transactions { transaction: { signatures, message }, meta: { err, ... },
// slot, blockTime }. The only header is the user-configured `Authorization`, so detection is by shape.

import { shortHex } from "./alchemy";
import {
  excerpt,
  lines,
  list,
  num,
  resolvePath,
  str,
  tags,
  MAX_LIST_ITEMS,
  type AutoResult,
  type AutoSource,
  type Body,
} from "./util";

const isObject = (v: unknown) => typeof v === "object" && v !== null;
const words = (v: string) => v.replace(/_/g, " ");
const account = (v: string) => shortHex(v) || "?";
// Amounts are shown as delivered: lamports for native transfers, Helius' tokenAmount for tokens.
const amount = (t: unknown, path: string) => String(num(t, path) ?? (str(t, path) || "?"));

// `transactionError` (enhanced) and `meta.err` (raw) are null on success, an object like
// { InstructionError: [0, { Custom: 1 }] } on failure.
function failure(value: unknown): string {
  return value === null || value === undefined ? "" : excerpt(JSON.stringify(value));
}

function enhanced(body: Body): AutoResult {
  const type = str(body, "type");
  const source = str(body, "source");
  const transfers = [
    ...list(body, "nativeTransfers").map(
      (t) => `${amount(t, "amount")} lamports ${account(str(t, "fromUserAccount"))} → ${account(str(t, "toUserAccount"))}`,
    ),
    ...list(body, "tokenTransfers").map(
      (t) =>
        `${amount(t, "tokenAmount")} ${account(str(t, "mint"))} ${account(str(t, "fromUserAccount"))} → ${account(str(t, "toUserAccount"))}`,
    ),
  ];
  const itemLines = transfers.slice(0, MAX_LIST_ITEMS).map((t) => `- ${t}`);
  if (transfers.length > MAX_LIST_ITEMS) itemLines.push(`… and ${transfers.length - MAX_LIST_ITEMS} more`);
  const slot = num(body, "slot");
  const error = failure(resolvePath(body, "transactionError"));
  const title =
    excerpt(str(body, "description")) ||
    (type ? `${words(type)}${source ? ` via ${words(source)}` : ""}` : "Solana transaction");
  return {
    // The description reads as a success ("X swapped 10 SOL ...") even when the tx failed.
    title: error ? `Failed: ${title}` : title,
    message: lines(
      ...itemLines,
      `Signature ${str(body, "signature")}`,
      slot !== null ? `Slot ${slot}` : "",
      error && `Error ${error}`,
    ),
    priority: error ? 4 : null,
    tags: tags("helius", type.toLowerCase(), source.toLowerCase()),
  };
}

function raw(body: Body): AutoResult {
  const signature = str(body, "transaction.signatures.0");
  const error = failure(resolvePath(body, "meta.err"));
  const label = `${error ? "Failed Solana" : "Solana"} transaction`;
  return {
    title: signature ? `${label} ${shortHex(signature)}` : label,
    message: lines(
      signature && `Signature ${signature}`,
      `Slot ${num(body, "slot")}`,
      error && `Error ${error}`,
    ),
    priority: error ? 4 : null,
    tags: ["helius"],
  };
}

const isEnhanced = (body: Body) =>
  typeof body.signature === "string" &&
  typeof body.feePayer === "string" &&
  typeof body.type === "string" &&
  Array.isArray(body.accountData);

export const heliusSource: AutoSource = {
  id: "helius",
  detect: (body) =>
    isEnhanced(body) || (isObject(body.transaction) && isObject(body.meta) && typeof body.slot === "number"),
  extract: (body) => (isEnhanced(body) ? enhanced(body) : raw(body)),
};
