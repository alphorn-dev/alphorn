// Claude Platform (Managed Agents) webhooks:
// https://platform.claude.com/docs/en/managed-agents/webhooks
// Thin envelope with ids only: { type: "event", id: "whe_...", created_at, data: { type:
// "session.status_idled", id, organization_id, workspace_id } }. Signed with the Standard
// Webhooks headers (webhook-id/-timestamp/-signature), which OpenAI and others share, so it
// is detected by body.

import { lookup, str, tags, type AutoResult, type AutoSource, type Body } from "./util";

const TITLES: Record<string, string> = {
  "session.status_idled": "Claude session idle (awaiting input)",
};

const PRIORITY: Record<string, number> = {
  "session.budget_reached": 4,
  "session.status_terminated": 4,
  "deployment_run.failed": 4,
  "deployment.paused": 4,
  "vault_credential.refresh_failed": 4,
  "session.status_idled": 3,
  "session.status_rescheduled": 3,
  "deployment_run.succeeded": 2,
  "session.outcome_evaluation_ended": 2,
};

function claudePlatform(body: Body): AutoResult {
  const type = str(body, "data.type");
  const resource = type.split(".")[0];
  return {
    title: lookup(TITLES, type) ?? `Claude: ${type.replace(/[._]/g, " ")}`,
    message: str(body, "data.id"),
    // Unlisted lifecycle events are informational; a failure type added later must not be.
    priority: lookup(PRIORITY, type) ?? (/fail|error/.test(type) ? 4 : 1),
    tags: tags("claude", resource, type),
  };
}

export const claudePlatformSource: AutoSource = {
  id: "claude-platform",
  detect: (body) =>
    body.type === "event" && str(body, "id").startsWith("whe_") && Boolean(str(body, "data.type")),
  extract: (body) => claudePlatform(body),
};
