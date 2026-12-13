// Braintrust alert webhooks: https://docs.braintrust.dev/observe/alerts#webhook-payloads
// Unsigned fixed JSON, detected by shape: { organization, project: { id, name }, automation: { id,
// name, event_type, url?, ... }, details }. event_type "logs": details { is_test, message, count,
// related_logs_url }. "windowed" (time window): details { transition, message }.
// "environment_update": details { environment: { slug }, object_type, prompt | dataset, action }.

import { lines, lookup, resolvePath, str, tags, type AutoResult, type AutoSource, type Body } from "./util";

const TRANSITION: Record<string, number> = {
  firing: 4,
  renotify: 4,
  evaluation_failed: 4,
  scheduled: 3,
  recovery: 2,
  evaluation_recovered: 2,
};

function priority(body: Body, eventType: string): number | null {
  if (resolvePath(body, "details.is_test") === true) return 1;
  if (eventType === "logs") return 4;
  if (eventType === "windowed") return lookup(TRANSITION, str(body, "details.transition")) ?? null;
  return null;
}

function braintrust(body: Body): AutoResult {
  const eventType = str(body, "automation.event_type");
  const objectType = str(body, "details.object_type");
  // Environment alerts carry no message: "prompt summarizer update in production".
  const change = objectType
    ? [
        objectType,
        str(body, "details.prompt.slug") || str(body, "details.dataset.name"),
        str(body, "details.action"),
        str(body, "details.environment.slug") && `in ${str(body, "details.environment.slug")}`,
      ]
        .filter(Boolean)
        .join(" ")
    : "";
  return {
    title: str(body, "automation.name") || "Braintrust alert",
    message: lines(
      str(body, "details.message") || change,
      str(body, "details.related_logs_url") || str(body, "automation.url"),
    ),
    priority: priority(body, eventType),
    tags: tags("braintrust", str(body, "project.name"), eventType),
  };
}

export const braintrustSource: AutoSource = {
  id: "braintrust",
  detect: (body) => {
    const details = resolvePath(body, "details");
    return (
      Boolean(str(body, "automation.id")) &&
      Boolean(str(body, "automation.event_type")) &&
      Boolean(str(body, "project.id")) &&
      typeof details === "object" &&
      details !== null
    );
  },
  extract: (body) => braintrust(body),
};
