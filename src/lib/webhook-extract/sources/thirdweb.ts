// thirdweb webhooks, two products with their own signature headers.
// Bridge: x-payload-signature or x-pay-signature. Payloads from the SDK's zod schema
// (thirdweb-dev/js packages/thirdweb/src/bridge/Webhook.ts, Bridge.Webhook.parse), version 2:
// - "pay.onchain-transaction": data { action: TRANSFER | BUY | SELL, status, originToken,
//   originAmount, destinationToken, destinationAmount, sender, receiver, transactions }.
// - "pay.onramp-transaction": data { id, onramp (provider), status, amount, currency,
//   currencyAmount, token, receiver, sender?, transactionHash? }.
// status is PENDING | COMPLETED | FAILED; amounts are base-unit integers (coerced from string).
// Engine (https://portal.thirdweb.com/engine/v2/features/webhooks, thirdweb-dev/engine
// src/worker/tasks/send-webhook-worker.ts): x-engine-signature. Transaction events carry
// { queueId, status: queued | sent | mined | errored | cancelled, onchainStatus, chainId,
// functionName, errorMessage, transactionHash, ... }; backend_wallet_balance carries
// { walletAddress, minimumBalance, currentBalance, chainId, message }.

import { shortHex } from "./alchemy";
import { fromBaseUnits, list, lines, num, resolvePath, str, tags, MAX_LIST_ITEMS, type AutoResult, type AutoSource, type Body } from "./util";

// Base units to a decimal amount; marked as raw units when the amount is not exact or the
// decimals are unknown, so it never reads as a token amount off by 10^decimals.
function tokenAmount(raw: string, token: unknown): string {
  const symbol = str(token, "symbol");
  const value = fromBaseUnits(raw, resolvePath(token, "decimals"));
  if (value !== null) return [value, symbol].filter(Boolean).join(" ");
  return `${raw} (raw units${symbol ? `, ${symbol}` : ""})`;
}

// String or number field as text (chain ids and amounts arrive as either). A number beyond
// 2^53 was already rounded by JSON.parse: marked approximate, in plain digits.
function strOrNum(obj: unknown, path: string): string {
  const n = num(obj, path);
  if (str(obj, path) || n === null) return str(obj, path);
  return Number.isSafeInteger(n) ? String(n) : `≈${n.toLocaleString("en-US", { useGrouping: false, maximumFractionDigits: 20 })}`;
}

function onramp(data: unknown): AutoResult {
  const status = str(data, "status").toLowerCase();
  const provider = str(data, "onramp");
  const fiat = num(data, "currencyAmount");
  const paid = fiat !== null ? [String(fiat), str(data, "currency")].filter(Boolean).join(" ") : "";
  const amount = strOrNum(data, "amount");
  const got = amount && tokenAmount(amount, resolvePath(data, "token"));
  const amounts = [paid, got].filter(Boolean).join(" → ");
  const label = ["Onramp", status].filter(Boolean).join(" ");
  const chain = strOrNum(data, "token.chainId");
  return {
    title: amounts ? `${label}: ${amounts}` : label,
    message: lines(
      provider && `Provider ${provider}`,
      str(data, "receiver") && `To ${str(data, "receiver")}${chain ? ` (chain ${chain})` : ""}`,
      str(data, "transactionHash") && `tx ${str(data, "transactionHash")}`,
      str(data, "id") && `Onramp ${str(data, "id")}`,
    ),
    priority: status === "failed" ? 4 : null,
    tags: tags("thirdweb", "onramp", status, provider.toLowerCase()),
  };
}

function bridge(body: Body): AutoResult {
  const data = resolvePath(body, "data");
  if (str(body, "type") === "pay.onramp-transaction") return onramp(data);
  const status = str(data, "status").toLowerCase();
  const action = str(data, "action").toLowerCase();
  const originAmount = strOrNum(data, "originAmount");
  const destAmount = strOrNum(data, "destinationAmount");
  const origin = originAmount && tokenAmount(originAmount, resolvePath(data, "originToken"));
  const dest = destAmount && tokenAmount(destAmount, resolvePath(data, "destinationToken"));
  const amounts = [origin, dest].filter(Boolean).join(" → ");
  const label = ["Bridge", action, status].filter(Boolean).join(" ");
  const sourceChain = strOrNum(data, "originToken.chainId");
  const destChain = strOrNum(data, "destinationToken.chainId");
  return {
    title: amounts ? `${label}: ${amounts}` : label,
    message: lines(
      str(data, "sender") && `From ${str(data, "sender")}${sourceChain ? ` (chain ${sourceChain})` : ""}`,
      str(data, "receiver") && `To ${str(data, "receiver")}${destChain ? ` (chain ${destChain})` : ""}`,
      ...list(data, "transactions")
        .slice(0, MAX_LIST_ITEMS)
        .map((t) => {
          const chain = strOrNum(t, "chainId");
          return str(t, "transactionHash") && `- tx ${str(t, "transactionHash")}${chain ? ` (chain ${chain})` : ""}`;
        }),
    ),
    priority: status === "failed" ? 4 : null,
    tags: tags("thirdweb", "bridge", status, action),
  };
}

function engine(body: Body): AutoResult {
  const wallet = str(body, "walletAddress");
  if (wallet && str(body, "minimumBalance")) {
    const chain = strOrNum(body, "chainId");
    return {
      title: `Backend wallet low balance: ${shortHex(wallet)}${chain ? ` (chain ${chain})` : ""}`,
      message: str(body, "message"),
      priority: 4,
      tags: tags("thirdweb", "engine", "backend_wallet_balance"),
    };
  }
  const status = str(body, "status");
  const onchain = str(body, "onchainStatus");
  const shown = onchain === "reverted" ? onchain : status;
  const fn = str(body, "functionName");
  const chain = strOrNum(body, "chainId");
  const what = [fn, chain && `(chain ${chain})`].filter(Boolean).join(" ");
  return {
    title: shown ? `Transaction ${shown}${what ? `: ${what}` : ""}` : "Transaction update",
    message: lines(
      str(body, "errorMessage"),
      str(body, "transactionHash") && `tx ${str(body, "transactionHash")}`,
      str(body, "queueId") && `Queue ${str(body, "queueId")}`,
    ),
    priority: status === "errored" || onchain === "reverted" ? 4 : null,
    tags: tags("thirdweb", "engine", shown),
  };
}

export const thirdwebSource: AutoSource = {
  id: "thirdweb",
  detect: (_body, headers) =>
    Boolean(headers["x-payload-signature"] || headers["x-pay-signature"] || headers["x-engine-signature"]),
  extract: (body, headers) => (headers["x-engine-signature"] ? engine(body) : bridge(body)),
};
