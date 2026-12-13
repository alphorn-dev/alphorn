// Safe (Safe{Wallet}) webhooks from the Safe Events Service, which forwards the Transaction
// Service events unchanged:
// https://github.com/safe-global/safe-transaction-service/blob/main/docs/events.md
// Every event has `type` and `chainId` (decimal string); `address` (the Safe) is missing on
// REORG_DETECTED and can be null on delegate events. Only header is X-Delivery-Id, so
// detection is by shape: a known Safe event type plus a string chainId.

import { shortHex } from "./alchemy";
import { fromBaseUnits, lines, lookup, num, resolvePath, str, tags, type AutoResult, type AutoSource, type Body } from "./util";

const EVENTS: Record<string, string> = {
  SAFE_CREATED: "Safe created",
  PENDING_MULTISIG_TRANSACTION: "transaction awaiting confirmation",
  NEW_CONFIRMATION: "new confirmation",
  EXECUTED_MULTISIG_TRANSACTION: "transaction executed",
  DELETED_MULTISIG_TRANSACTION: "transaction deleted",
  MODULE_TRANSACTION: "module transaction",
  INCOMING_ETHER: "incoming native transfer",
  OUTGOING_ETHER: "outgoing native transfer",
  INCOMING_TOKEN: "incoming token transfer",
  OUTGOING_TOKEN: "outgoing token transfer",
  MESSAGE_CREATED: "message created",
  MESSAGE_CONFIRMATION: "message signed",
  NEW_DELEGATE: "delegate added",
  UPDATED_DELEGATE: "delegate updated",
  DELETED_DELEGATE: "delegate removed",
  SAFE_CONFIG_UPDATED: "configuration changed",
  REORG_DETECTED: "reorg detected",
};

// SAFE_CONFIG_UPDATED `change` values; every one changes who or what controls the Safe.
const CHANGES: Record<string, string> = {
  ADDED_OWNER: "owner added",
  REMOVED_OWNER: "owner removed",
  CHANGED_THRESHOLD: "threshold changed",
  ENABLED_MODULE: "module enabled",
  DISABLED_MODULE: "module disabled",
  CHANGED_GUARD: "guard changed",
  CHANGED_MODULE_GUARD: "module guard changed",
  CHANGED_FALLBACK_HANDLER: "fallback handler changed",
  CHANGED_MASTER_COPY: "master copy changed",
};

// Field -> label for the message, in display order.
const FIELDS: [string, string][] = [
  ["safeTxHash", "safeTxHash"],
  ["txHash", "tx"],
  ["to", "To"],
  ["owner", "Owner"],
  ["executor", "Executor"],
  ["module", "Module"],
  ["messageHash", "Message"],
  ["delegate", "Delegate"],
  ["delegator", "Delegator"],
  ["data.owner", "Owner"],
  ["data.module", "Module"],
  ["data.guard", "Guard"],
  ["data.moduleGuard", "Module guard"],
  ["data.fallbackHandler", "Fallback handler"],
  ["data.masterCopy", "Master copy"],
];

function safe(body: Body): AutoResult {
  const type = str(body, "type");
  const chain = str(body, "chainId");
  const address = str(body, "address");
  const change = str(body, "change");
  const failed = type === "EXECUTED_MULTISIG_TRANSACTION" && resolvePath(body, "isFailed") === true;
  const what = failed
    ? "transaction failed"
    : (lookup(CHANGES, change) ?? lookup(EVENTS, type) ?? type.toLowerCase());

  const value = str(body, "value");
  // Native currency has 18 decimals on every EVM chain Safe supports; its symbol differs per chain.
  const native = type === "INCOMING_ETHER" || type === "OUTGOING_ETHER" ? fromBaseUnits(value, 18) : null;
  const token = str(body, "tokenAddress");
  const tokenId = str(body, "tokenId") || String(num(body, "tokenId") ?? "");
  const threshold = str(body, "data.threshold") || str(body, "status.threshold");
  const block = str(body, "blockNumber") || String(num(body, "blockNumber") ?? "");

  return {
    title: address
      ? `Safe ${shortHex(address)}: ${what}`
      : `Safe: ${what}${type === "REORG_DETECTED" && chain ? ` on chain ${chain}` : ""}`,
    message: lines(
      address && `Safe ${address}`,
      ...FIELDS.map(([path, label]) => str(body, path) && `${label} ${str(body, path)}`),
      // Token values stay raw base units: the payload has no decimals to format them with.
      native !== null
        ? `Value ${native} (native currency)`
        : value && `Value ${value}${token ? ` (token ${token})` : ""}`,
      tokenId && `Token #${tokenId}${token ? ` (${token})` : ""}`,
      threshold && `Threshold ${threshold}`,
      block && `Block ${block}`,
    ),
    priority: failed || type === "SAFE_CONFIG_UPDATED" || type === "REORG_DETECTED" ? 4 : null,
    tags: tags("safe", type.toLowerCase(), chain && `chain:${chain}`, change.toLowerCase()),
  };
}

export const safeSource: AutoSource = {
  id: "safe",
  detect: (body) => lookup(EVENTS, str(body, "type")) !== undefined && typeof body.chainId === "string",
  extract: (body) => safe(body),
};
