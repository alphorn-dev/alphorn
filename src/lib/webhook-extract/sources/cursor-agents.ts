// Cursor Cloud Agents webhooks (docs now branded "Grok Build"):
// https://docs.grok.com/build/agents-window/cloud-agent/api/webhooks
// Only `statusChange`, sent when an agent reaches FINISHED or ERROR. Headers X-Webhook-Signature,
// X-Webhook-ID, X-Webhook-Event, User-Agent "Cursor-Agent-Webhook/1.0". Body: { event, timestamp,
// id: "bc_...", status, source: { repository, ref }, target: { url, branchName, prUrl }, summary },
// all optional when unavailable. Project chat runs drop `summary` and add `runId` and
// chat: { id, projectId, conversationKey }, with ids like "bc-0000...".
// Mapped to the ai-agents conventions: 2 = finished, 4 = failed.

import { excerpt, lines, lookup, str, tags, type AutoResult, type AutoSource, type Body } from "./util";

const STATUS: Record<string, { state: string; priority: number; text: string }> = {
  FINISHED: { state: "completed", priority: 2, text: "Agent finished" },
  ERROR: { state: "error", priority: 4, text: "Agent failed" },
};

function cursorAgent(body: Body): AutoResult {
  const status = str(body, "status");
  const mapped = lookup(STATUS, status);
  // "https://github.com/org/repo" (or "github.com/org/repo") -> "org/repo".
  const repo = str(body, "source.repository").split("/").filter(Boolean).slice(-2).join("/");
  const subject = repo || str(body, "chat.conversationKey");
  return {
    title: `Cursor${subject ? ` - ${subject}` : ""}${mapped || !status ? "" : `: ${status}`}`,
    message: lines(
      excerpt(str(body, "summary")) || mapped?.text || "",
      str(body, "target.prUrl"),
      str(body, "target.url"),
    ),
    priority: mapped?.priority ?? null,
    tags: tags("ai-agent", "cursor", mapped?.state ?? ""),
  };
}

export const cursorAgentsSource: AutoSource = {
  id: "cursor-agents",
  detect: (body, headers) =>
    (headers["user-agent"] ?? "").startsWith("Cursor-Agent-Webhook/") ||
    (body.event === "statusChange" && /^bc[-_]/.test(str(body, "id")) && Boolean(str(body, "status"))),
  extract: (body) => cursorAgent(body),
};
