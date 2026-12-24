// Pulseward (self-hosted error tracking, observability, security and uptime) notifications. Its
// "Alphorn" channel sends Alphorn's native fields (title, message, priority, tags) plus structured
// context; its "Generic webhook" channel sends { event, severity, title, body, url, fields,
// project, org, source, data }. Both carry the X-Pulseward-Event header.

import {
  list,
  listTags,
  lookup,
  num,
  str,
  tags,
  type AutoResult,
  type AutoSource,
  type Body,
} from "./util";

// Pulseward severities on the 1-5 scale, like its own Alphorn channel maps them.
const SEVERITY_PRIORITY: Record<string, number> = {
  critical: 5,
  error: 4,
  warning: 3,
  info: 2,
  resolved: 2,
};

function pulseward(body: Body, headers: Record<string, string>): AutoResult {
  const event = str(body, "event") || headers["x-pulseward-event"] || "";
  const severity = str(body, "severity");
  // The Alphorn channel sends module separately ("source" is "pulseward"); the Generic webhook
  // sends the module as "source".
  const sender = str(body, "module") || str(body, "source");
  const native = list(body, "tags").filter((t): t is string => typeof t === "string");

  let message = str(body, "message");
  if (!message) {
    const facts = list(body, "fields")
      .map((f) => [str(f, "name"), str(f, "value")])
      .filter(([name, value]) => name && value)
      .map(([name, value]) => `${name}: ${value}`);
    message = [str(body, "body"), ...facts, str(body, "url")].filter(Boolean).join("\n");
  }
  const priority = num(body, "priority");
  return {
    title: str(body, "title") || `Pulseward ${event || "notification"}`,
    message,
    priority:
      priority !== null && priority >= 1 && priority <= 5
        ? Math.round(priority)
        : (lookup(SEVERITY_PRIORITY, severity) ?? null),
    tags: native.length
      ? listTags(native.filter(Boolean))
      : tags(
          "pulseward",
          sender && `source:${sender}`,
          event && `event:${event}`,
          severity && `severity:${severity}`,
          str(body, "project.slug") && `project:${str(body, "project.slug")}`,
        ),
  };
}

export const pulsewardSource: AutoSource = {
  id: "pulseward",
  detect: (body, headers) =>
    Boolean(headers["x-pulseward-event"]) ||
    (body.source === "pulseward" && typeof body.event === "string"),
  extract: (body, headers) => pulseward(body, headers),
};
