// OpenAI API webhooks: https://developers.openai.com/api/docs/guides/webhooks
// Standard Webhooks headers (webhook-id "wh_...", webhook-timestamp, webhook-signature) plus
// User-Agent "OpenAI/1.0 (...)". Thin body with ids only:
// { object: "event", id: "evt_...", type: "batch.failed", created_at, data: { id } }.
// Realtime/live call events send data.call_id or data.session_id instead and may omit `object`.

import { resolvePath, str, tags, type AutoResult, type AutoSource, type Body } from "./util";

function priority(type: string): number | null {
  if (type === "safety.deactivation_issued") return 5;
  if (
    type.endsWith(".failed") ||
    type === "batch.expired" ||
    type === "health.alert.triggered" ||
    type.startsWith("safety.")
  )
    return 4;
  if (type === "response.incomplete") return 3;
  if (/\.(succeeded|completed|cancell?ed)$/.test(type) || type === "health.alert.resolved") return 2;
  return null;
}

function openai(body: Body): AutoResult {
  const type = str(body, "type");
  return {
    title: `OpenAI: ${type.replace(/[._]/g, " ") || "event"}`,
    message: str(body, "data.id") || str(body, "data.call_id") || str(body, "data.session_id"),
    priority: priority(type),
    tags: tags("openai", type.split(".")[0]),
  };
}

export const openaiSource: AutoSource = {
  id: "openai",
  detect: (body, headers) =>
    (headers["user-agent"] ?? "").startsWith("OpenAI/") ||
    // The webhook-* headers are shared by every Standard Webhooks sender; the wh_ delivery id and
    // the thin { data: { id } } body (no Stripe-style data.object) narrow it to OpenAI.
    ((headers["webhook-id"] ?? "").startsWith("wh_") &&
      body.object === "event" &&
      str(body, "type") !== "" &&
      str(body, "data.id") !== "" &&
      resolvePath(body, "data.object") === undefined),
  extract: (body) => openai(body),
};
