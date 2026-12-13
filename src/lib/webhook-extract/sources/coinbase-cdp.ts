// Coinbase Developer Platform (CDP) webhooks: https://docs.cdp.coinbase.com/webhooks/overview
// Headers: X-Webhook-Signature (X-Hook0-Signature deprecated), X-Event-Id, X-Event-Type
// (https://docs.cdp.coinbase.com/webhooks/verify-signatures). Body shapes differ per product
// (types in @coinbase/cdp-sdk): payments and acceptance send { eventID | eventId, eventType,
// timestamp, data }, wallet activity { eventId, eventType, timestamp, data }, onramp a flat body
// with eventType, onchain activity and wallet.transaction.* a flat body without any type (only
// the X-Event-Type header names it); the signature docs also show { id, type, createdAt, data }.
// Netlify signs with an X-Webhook-Signature header too, so detection never relies on it.

import { shortHex } from "./alchemy";
import { lines, num, str, tags, type AutoResult, type AutoSource, type Body } from "./util";

// First segment of every event type in the subscription API's eventTypes enum.
const GROUPS = ["onchain", "wallet", "payments", "onramp", "offramp", "acceptance", "health", "customers"];

const known = (type: string) => {
  const parts = type.split(".");
  return parts.length === 3 && GROUPS.includes(parts[0]);
};

const isObject = (value: unknown) => typeof value === "object" && value !== null && !Array.isArray(value);

const eventType = (body: Body, headers: Record<string, string>) =>
  headers["x-event-type"] || str(body, "eventType") || str(body, "type");

// "1000000" or 1000000: Coinbase documents both string and numeric values. A number beyond
// 2^53 was already rounded by JSON.parse: marked approximate, in plain digits.
const text = (obj: unknown, path: string) => {
  const n = num(obj, path);
  if (str(obj, path) || n === null) return str(obj, path);
  return Number.isSafeInteger(n) ? String(n) : `≈${n.toLocaleString("en-US", { useGrouping: false, maximumFractionDigits: 20 })}`;
};

const amount = (value: string, asset: string) => (value ? `${value} ${asset.toUpperCase()}`.trim() : "");

function coinbaseCdp(body: Body, headers: Record<string, string>): AutoResult {
  const type = eventType(body, headers);
  const group = type.split(".")[0];
  const data: unknown = isObject(body.data) ? body.data : body;
  const network = str(data, "network") || str(data, "networkId") || str(data, "destinationNetwork");
  const tx =
    str(data, "transaction_hash") ||
    str(data, "transactionHash") ||
    str(data, "transaction_signature") ||
    str(data, "txHash");
  const baseTags = tags("coinbase", group, network.toLowerCase());

  // Decoded contract log: flat snake_case per the SDK schema, camelCase in the signature docs.
  const eventName = str(data, "event_name") || str(data, "eventName");
  if (eventName && (type === "onchain.activity.detected" || type.startsWith("wallet.activity."))) {
    const from = str(data, "parameters.from") || str(data, "from");
    const to = str(data, "parameters.to") || str(data, "to");
    // Raw integer from the log; the token's decimals are not in the payload.
    const value = text(data, "parameters.value") || text(data, "value");
    const contract = str(data, "contract_address") || str(data, "contractAddress");
    return {
      title: `[${network || "Coinbase"}] ${eventName}${from || to ? ` ${shortHex(from)} → ${shortHex(to)}` : ""}`,
      message: lines(value && `Value: ${value} (raw units)`, contract && `Contract: ${contract}`, tx && `tx ${tx}`),
      priority: null,
      tags: baseTags,
    };
  }

  const transfer = str(data, "sourceAmount")
    ? `${amount(str(data, "sourceAmount"), str(data, "sourceAsset"))} → ${amount(str(data, "targetAmount"), str(data, "targetAsset"))}`
    : "";
  const purchase =
    amount(str(data, "purchaseAmount") || str(data, "purchaseAmount.value"), str(data, "purchaseCurrency")) ||
    amount(str(data, "paymentSession.amount"), str(data, "paymentSession.asset"));
  const status = str(data, "status") || str(data, "paymentSession.status");
  const reason =
    str(data, "failureReason") || str(data, "error.message") || str(data, "authorization.error.message");

  return {
    title: `Coinbase CDP: ${type.replace(/[._]/g, " ") || "event"}`,
    message: lines(
      (transfer || purchase) && `Amount: ${transfer || purchase}`,
      network && `Network: ${network}`,
      str(data, "address") && `Address: ${str(data, "address")}`,
      status && `Status: ${status}`,
      reason && `Reason: ${reason}`,
      tx && `tx ${tx}`,
    ),
    priority: /[._]failed$/.test(type) ? 4 : null,
    tags: baseTags,
  };
}

export const coinbaseCdpSource: AutoSource = {
  id: "coinbase-cdp",
  detect: (body, headers) => {
    const headerType = headers["x-event-type"];
    if (headerType) return known(headerType) && Boolean(headers["x-event-id"]);
    if (known(str(body, "eventType"))) return Boolean(str(body, "timestamp") || str(body, "createdAt"));
    return known(str(body, "type")) && str(body, "createdAt") !== "" && isObject(body.data);
  },
  extract: (body, headers) => coinbaseCdp(body, headers),
};
