// Tenderly alert webhooks: https://docs.tenderly.co/monitoring/alerts/destinations/project-scoped.md
// Body { id, event_type: "ALERT" | "TEST", alert_id, transaction }, signed with the
// x-tenderly-signature header. Transaction fields from the delivered payload shown in
// https://docs.tenderly.co/monitoring/alerts/tutorials/webhooks.md and the zod schema of a
// production receiver (safe-global/safe-client-gateway, src/modules/alerts/routes/entities/
// schemas/alerts.schema.ts): network (chain id as a string), block_number, hash, from, to.
// The payload has no success/failure status, so the formatter does not guess one.

import { shortHex } from "./alchemy";
import { lines, num, resolvePath, str, tags, type AutoResult, type AutoSource, type Body } from "./util";

function tenderly(body: Body): AutoResult {
  const eventType = str(body, "event_type");
  const tx = resolvePath(body, "transaction");
  const chain = str(tx, "network") || str(tx, "network_id");
  const hash = str(tx, "hash");
  const block = num(tx, "block_number");
  const alertId = str(body, "alert_id");
  const test = eventType === "TEST";
  const label = test ? "Tenderly test webhook" : "Tenderly alert";
  return {
    title: hash ? `${label}: tx ${shortHex(hash)}${chain ? ` on chain ${chain}` : ""}` : label,
    message: lines(
      str(tx, "from") && `From ${str(tx, "from")}`,
      str(tx, "to") && `To ${str(tx, "to")}`,
      hash && `tx ${hash}`,
      block !== null ? `Block ${block}` : "",
      alertId && `Alert ${alertId}`,
    ),
    priority: test ? 1 : 3,
    tags: tags("tenderly", eventType.toLowerCase(), chain && `chain:${chain}`),
  };
}

export const tenderlySource: AutoSource = {
  id: "tenderly",
  detect: (_body, headers) => Boolean(headers["x-tenderly-signature"]),
  extract: (body) => tenderly(body),
};
