// Perplexity Monitors webhooks: https://docs.perplexity.ai/docs/monitors/overview
// Standard Webhooks headers (webhook-id equals the body `id`, "evt_..."), so detected by body:
// { id, object: "event", type: "monitor.changes.detected", timestamp, data: { monitor: { id, name,
// status, pause_reason? }, run?: { status, error?: { code, message }, counts: { changes },
// changes: [{ type, url, title, ... }] } } }. Events: monitor.created, monitor.changes.detected,
// monitor.run.completed, monitor.paused, and monitor.webhook.test (data.monitor only).

import {
  MAX_LIST_ITEMS,
  lines,
  list,
  lookup,
  num,
  resolvePath,
  str,
  tags,
  type AutoResult,
  type AutoSource,
  type Body,
} from "./util";

const PRIORITY: Record<string, number> = {
  "monitor.paused": 4,
  "monitor.changes.detected": 3,
  "monitor.created": 2,
  "monitor.run.completed": 2,
  "monitor.webhook.test": 1,
};

function perplexity(body: Body): AutoResult {
  const type = str(body, "type");
  const name = str(body, "data.monitor.name") || str(body, "data.monitor.id") || "Perplexity monitor";
  const changes = num(body, "data.run.counts.changes") ?? 0;
  const failed = str(body, "data.run.status") === "failed";
  const what = changes > 0 ? `${changes} change${changes === 1 ? "" : "s"}` : type.replace(/^monitor\./, "").replace(/[._]/g, " ");
  return {
    title: `${name}: ${failed ? "run failed" : what || "event"}`,
    message: lines(
      str(body, "data.monitor.pause_reason"),
      str(body, "data.run.error.message"),
      ...list(body, "data.run.changes")
        .slice(0, MAX_LIST_ITEMS)
        .map((change) => lines(str(change, "title"), str(change, "url"))),
    ),
    priority: failed ? 4 : (lookup(PRIORITY, type) ?? null),
    tags: tags("perplexity", type),
  };
}

export const perplexitySource: AutoSource = {
  id: "perplexity",
  detect: (body) => {
    const monitor = resolvePath(body, "data.monitor");
    return (
      body.object === "event" &&
      str(body, "type").startsWith("monitor.") &&
      typeof monitor === "object" &&
      monitor !== null &&
      !Array.isArray(monitor)
    );
  },
  extract: (body) => perplexity(body),
};
