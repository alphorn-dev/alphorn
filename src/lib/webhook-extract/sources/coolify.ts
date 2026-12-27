// Coolify "Webhook" notification channel: { success, message, event, ...details }.
// It sends no identifying header, so detection relies on the known event names.
// Source: https://github.com/coollabsio/coolify/tree/v4.x/app/Notifications (toWebhook methods)

import {
  str,
  num,
  list,
  lines,
  tags,
  excerpt,
  lookup,
  MAX_LIST_ITEMS,
  type AutoSource,
  type Body,
  type AutoResult,
} from "./util";

// `title` replaces messages that are whole sentences; the message then moves to the body.
const EVENTS: Record<string, { priority: number | null; title?: string }> = {
  high_disk_usage: { priority: 4 },
  server_unreachable: { priority: 4 },
  server_reachable: { priority: 2 },
  server_patch_check: { priority: null },
  server_patch_check_error: { priority: 4 },
  docker_cleanup_success: { priority: 2 },
  docker_cleanup_failed: { priority: 4 },
  hetzner_deletion_failed: { priority: 4, title: "Hetzner server deletion failed" },
  traefik_version_outdated: { priority: null },
  deployment_success: { priority: 2 },
  deployment_failed: { priority: 4 },
  status_changed: { priority: 4 },
  restart_limit_reached: { priority: 4 },
  container_restarted: { priority: null },
  backup_success: { priority: 2 },
  backup_success_with_s3_warning: { priority: 4 },
  backup_failed: { priority: 4 },
  task_success: { priority: 2 },
  task_failed: { priority: 4 },
  task_disabled: { priority: 4 },
  ssl_certificate_renewal: { priority: null, title: "SSL certificates renewed, redeploy needed" },
  test: { priority: null, title: "Coolify test notification" },
};

function coolify(body: Body): AutoResult {
  const event = str(body, "event");
  const known = lookup(EVENTS, event);
  const message = str(body, "message");
  const server = str(body, "server_name");
  const name =
    str(body, "application_name") ||
    str(body, "resource_name") ||
    str(body, "database_name") ||
    str(body, "task_name") ||
    str(body, "container_name") ||
    server;
  const usage = num(body, "disk_usage");
  const threshold = num(body, "threshold");
  const project = str(body, "project");
  const environment = str(body, "environment");
  const pullRequest = num(body, "pull_request_id");
  const updates = num(body, "total_updates");
  const detail =
    str(body, "error") ||
    str(body, "error_message") ||
    str(body, "error_output") ||
    str(body, "s3_error") ||
    str(body, "cleanup_message") ||
    str(body, "output");
  const headline = `${known?.title ?? message}${usage === null ? "" : ` (${usage}%)`}`;

  return {
    title: name ? `${name}: ${headline}` : headline,
    message:
      lines(
        known?.title ? message : "",
        usage === null ? "" : `Disk usage: ${usage}%${threshold === null ? "" : ` (threshold: ${threshold}%)`}`,
        server && server !== name ? `Server: ${server}` : "",
        project && `Project: ${project}${environment && ` (${environment})`}`,
        pullRequest === null ? "" : `Pull request: #${pullRequest}`,
        updates === null ? "" : `Updates: ${updates}`,
        ...list(body, "servers")
          .slice(0, MAX_LIST_ITEMS)
          .map((s) => `${str(s, "name")}: ${str(s, "current_version")} -> ${str(s, "latest_version")}`),
        excerpt(detail),
        str(body, "url") || str(body, "deployment_url")
      ) || message,
    priority: known?.priority ?? null,
    tags: tags("coolify", event, name.toLowerCase()),
  };
}

export const coolifySource: AutoSource = {
  id: "coolify",
  detect: (body) =>
    typeof body.success === "boolean" &&
    typeof body.message === "string" &&
    typeof body.event === "string" &&
    // "test" alone is too generic, Coolify's test message names itself.
    (body.event === "test" ? body.message.includes("Coolify") : lookup(EVENTS, body.event) !== undefined),
  extract: (body) => coolify(body),
};
