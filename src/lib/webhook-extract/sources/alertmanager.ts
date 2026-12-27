import {
  str,
  list,
  lines,
  tags,
  MAX_LIST_ITEMS,
  type AutoSource,
  type Body,
  type AutoResult,
} from "./util";

function severityPriority(severity: string): number {
  const level = severity.toLowerCase();
  if (level === "critical") return 5;
  if (level === "info") return 3;
  return 4;
}

// commonLabels has a severity only when all alerts of the group share it; otherwise the
// highest one that is still firing counts.
function groupSeverity(body: Body): string {
  const common = str(body, "commonLabels.severity");
  if (common) return common;
  return list(body, "alerts")
    .filter((a) => str(a, "status") === "firing")
    .map((a) => str(a, "labels.severity"))
    .reduce((top, s, i) => (i === 0 || severityPriority(s) > severityPriority(top) ? s : top), "");
}

function alertPriority(body: Body): number {
  return str(body, "status") === "resolved" ? 2 : severityPriority(groupSeverity(body));
}

function alertmanager(body: Body): AutoResult {
  const status = str(body, "status");
  const alerts = list(body, "alerts");
  const name = str(body, "commonLabels.alertname") || "Alert";
  // A group that is still firing also lists the alerts that already resolved: those go last.
  const firing = alerts.filter((a) => str(a, "status") !== "resolved");
  const resolved = alerts.filter((a) => str(a, "status") === "resolved");
  const alertLines = [...firing, ...resolved].slice(0, MAX_LIST_ITEMS).map((a) => {
    const summary = str(a, "annotations.summary") || str(a, "labels.alertname");
    const description = str(a, "annotations.description");
    const text = `${summary}${description ? `: ${description}` : ""}`;
    // Many rules don't name the affected target in their annotations.
    const target = ["instance", "namespace", "pod"]
      .map((label) => str(a, `labels.${label}`))
      .filter((value) => value && !text.includes(value))
      .join(", ");
    const prefix = status !== "resolved" && str(a, "status") === "resolved" ? "Resolved: " : "";
    return `- ${prefix}${text}${target ? ` (${target})` : ""}`;
  });
  return {
    title: `[${status.toUpperCase()}:${status === "resolved" ? alerts.length : firing.length}] ${name}`,
    message: lines(
      str(body, "commonAnnotations.summary"),
      ...alertLines,
      str(body, "externalURL")
    ),
    priority: alertPriority(body),
    tags: tags("alertmanager", status, groupSeverity(body)),
  };
}

function grafana(body: Body): AutoResult {
  const base = alertmanager(body);
  return {
    ...base,
    // Grafana pre-renders title/message from its notification templates.
    title: str(body, "title") || base.title,
    message: str(body, "message") || base.message,
    tags: tags("grafana", str(body, "status"), groupSeverity(body)),
  };
}

// Grafana unified alerting sends an Alertmanager-compatible payload plus
// its own orgId/title/message fields.
function isAlertmanagerShape(body: Body): boolean {
  return Array.isArray(body.alerts) && str(body, "groupKey") !== "";
}

export const grafanaSource: AutoSource = {
  id: "grafana",
  detect: (body) => isAlertmanagerShape(body) && "orgId" in body,
  extract: (body) => grafana(body),
};

export const alertmanagerSource: AutoSource = {
  id: "alertmanager",
  detect: (body) => isAlertmanagerShape(body),
  extract: (body) => alertmanager(body),
};
