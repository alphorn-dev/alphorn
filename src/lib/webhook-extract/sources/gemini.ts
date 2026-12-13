// Gemini API webhooks: https://aistudio.google.com/docs/webhooks
// Standard Webhooks headers (shared with OpenAI, Anthropic, Perplexity and others), so detected by
// body. Thin envelope: { type: "batch.succeeded", version: "v1", timestamp, data: { id, ... } }.
// data per the event catalog: output_file_uri on batch.succeeded and video.generated (plus
// file_name), error_code and error_message on batch.failed and interaction.failed.

import { lines, lookup, resolvePath, str, tags, type AutoResult, type AutoSource, type Body } from "./util";

// The full event catalog; priority per event.
const EVENTS: Record<string, number> = {
  "batch.succeeded": 2,
  "batch.cancelled": 2,
  "batch.expired": 4,
  "batch.failed": 4,
  "interaction.requires_action": 3,
  "interaction.completed": 2,
  "interaction.failed": 4,
  "interaction.cancelled": 2,
  "video.generated": 2,
};

function gemini(body: Body): AutoResult {
  const type = str(body, "type");
  const error = str(body, "data.error_message");
  return {
    title: `Gemini: ${type.replace(/[._]/g, " ") || "event"}`,
    message:
      (error ? lines(error, str(body, "data.error_code")) : "") ||
      str(body, "data.output_file_uri") ||
      str(body, "data.id"),
    priority: lookup(EVENTS, type) ?? null,
    tags: tags("gemini", type.split(".")[0]),
  };
}

export const geminiSource: AutoSource = {
  id: "gemini",
  detect: (body) => {
    const data = resolvePath(body, "data");
    return (
      body.version === "v1" &&
      lookup(EVENTS, str(body, "type")) !== undefined &&
      typeof data === "object" &&
      data !== null &&
      !Array.isArray(data)
    );
  },
  extract: (body) => gemini(body),
};
