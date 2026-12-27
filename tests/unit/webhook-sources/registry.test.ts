import { describe, it, expect } from "vitest";
import { SOURCES } from "@/lib/webhook-extract/sources";
import { extractAuto } from "@/lib/webhook-extract/auto";

type Case = [id: string, body: Record<string, unknown>, headers?: Record<string, string>];

// One minimal payload per source. Each must be claimed by its own source and
// not by an earlier one in SOURCES (ordering conflicts surface here).
const CASES: Case[] = [
  ["gitea", { action: "opened", repository: { full_name: "a/b" } }, { "x-gitea-event": "issues", "x-github-event": "issues" }],
  ["github", { action: "opened", repository: { full_name: "a/b" } }, { "x-github-event": "issues" }],
  ["gitlab", { object_kind: "push" }, { "x-gitlab-event": "Push Hook" }],
  ["bitbucket", {}, { "x-event-key": "repo:push", "x-hook-uuid": "abc123" }],
  ["sentry", { action: "created", data: { issue: { title: "E", level: "error" } } }, { "sentry-hook-resource": "issue" }],
  ["pulseward", { event: "issue.new_issue", severity: "error", title: "New issue WEB-1: TypeError" }, { "x-pulseward-event": "issue.new_issue" }],
  ["linear", { action: "create", type: "Issue", data: {} }, { "linear-event": "Issue" }],
  ["vercel", { type: "deployment.error", payload: {} }, { "x-vercel-signature": "abc" }],
  ["circleci", { type: "workflow-completed" }, { "circleci-event-type": "workflow-completed" }],
  ["shopify", { name: "#1001" }, { "x-shopify-topic": "orders/create" }],
  ["pagerduty", { event: { event_type: "incident.triggered", resource_type: "incident", data: {} } }],
  ["aws-sns", { Type: "Notification", TopicArn: "arn:aws:sns:eu-west-1:1:alerts", MessageId: "abc123", Message: "hi" }],
  ["paddle", { event_id: "evt_1", event_type: "transaction.completed", notification_id: "ntf_1", data: {} }],
  ["lemonsqueezy", { meta: { event_name: "order_created" }, data: { type: "orders", attributes: {} } }],
  ["netlify", { site_id: "abc123", deploy_ssl_url: "https://example.com", state: "ready", name: "site" }],
  ["jira", { webhookEvent: "jira:issue_created", issue: { key: "PROJ-1", fields: { summary: "S" } } }],
  ["tenderly", { id: "e1", event_type: "ALERT", alert_id: "a1", transaction: { hash: "0xabc", network: "mainnet" } }, { "x-tenderly-signature": "abc" }],
  ["thirdweb", { queueId: "q1", status: "errored", chainId: "137", functionName: "transfer", errorMessage: "boom" }, { "x-engine-signature": "abc", "x-engine-timestamp": "1" }],
  ["btcpay", { deliveryId: "d1", webhookId: "w1", type: "InvoiceSettled", storeId: "s1", invoiceId: "i1" }, { "btcpay-sig": "sha256=abc" }],
  ["alchemy", { webhookId: "wh_test", type: "ADDRESS_ACTIVITY", event: { network: "ETH_MAINNET", activity: [] } }],
  ["coinbase-cdp", { eventID: "evt_1", eventType: "payments.transfers.failed", timestamp: "2025-01-01T00:00:00Z", data: { transferId: "transfer_1", status: "failed", failureReason: "Insufficient balance" } }],
  ["openai", { object: "event", id: "evt_1", type: "batch.failed", created_at: 1750287018, data: { id: "batch_1" } }, { "user-agent": "OpenAI/1.0 (+https://platform.openai.com/docs/webhooks)", "webhook-id": "wh_1" }],
  ["stripe", { object: "event", type: "charge.succeeded", data: { object: {} } }],
  ["claude-platform", { type: "event", id: "whe_9d5c1f7e", created_at: "2026-03-18T14:05:22Z", data: { type: "session.status_idled", id: "sesn_01XYZ" } }, { "webhook-id": "whe_9d5c1f7e", "webhook-timestamp": "1773842722", "webhook-signature": "v1,abc" }],
  ["gemini", { type: "batch.succeeded", version: "v1", timestamp: "2026-01-22T12:00:00Z", data: { id: "batch_123456", output_file_uri: "gs://my-bucket/results.jsonl" } }, { "webhook-id": "msg_1", "webhook-timestamp": "1", "webhook-signature": "v1,abc" }],
  ["perplexity", { id: "evt_1", object: "event", type: "monitor.changes.detected", data: { monitor: { id: "mon_01", name: "Battery recycling research" }, run: { status: "succeeded", counts: { changes: 0 }, changes: [] } } }, { "webhook-id": "evt_1" }],
  ["cursor-agents", { event: "statusChange", timestamp: "2024-01-15T10:30:00Z", id: "bc_abc123", status: "FINISHED", source: { repository: "https://github.com/your-org/your-repo", ref: "main" } }, { "user-agent": "Cursor-Agent-Webhook/1.0" }],
  ["braintrust", { organization: { id: "org_123" }, project: { id: "proj_456", name: "p" }, automation: { id: "a1", name: "High-Priority Factuality", event_type: "logs" }, details: { is_test: false, message: "5 logs triggered this alert." } }],
  ["agent-hooks", { session_id: "abc123", transcript_path: "/t.jsonl", cwd: "/home/user/my-project", hook_event_name: "Notification", message: "Claude needs your permission", notification_type: "permission_prompt" }],
  ["railway", { type: "Deployment.failed", resource: { project: { id: "p1", name: "shop" } }, severity: "WARNING" }],
  ["moralis", { streamId: "s1", chainId: "0x1", confirmed: true, block: { number: "1" }, erc20Transfers: [], txs: [] }],
  ["helius", { signature: "5nNtjezQMYBHvgSQmoRmJPiXGsPAWmJPoGSa64xanqrauogiVzFyGQhKeFataHGXq51jR2hjbzNTkPUpP787HAmL", feePayer: "CKs1E69a2e9TmH4mKKLrXFF8kD3ZnwKjoEuXa6sz9WqX", type: "TRANSFER", source: "SYSTEM_PROGRAM", description: "", accountData: [] }],
  ["safe", { type: "PENDING_MULTISIG_TRANSACTION", address: "0x5afe3855358e112b5647b952709e6165e1c1eeee", safeTxHash: "0xabc", chainId: "1" }],
  ["azure-monitor", { schemaId: "azureMonitorCommonAlertSchema", data: { essentials: { alertRule: "cpu" } } }],
  ["gcp-monitoring", { version: "1.2", incident: { incident_id: "abc123", policy_name: "cpu", state: "open" } }],
  ["statuspage", { meta: { unsubscribe: "https://example.com/u" }, page: { id: "abc123" }, incident: { name: "Outage", status: "investigating" } }],
  ["opsgenie", { action: "Create", alert: { alertId: "abc123", message: "Down" }, integrationName: "Webhook" }],
  ["uptime-kuma", { heartbeat: { status: 0 }, monitor: { name: "api" }, msg: "down" }],
  ["coolify", { success: false, message: "High disk usage detected", event: "high_disk_usage", server_name: "main", disk_usage: 81, threshold: 80 }],
  ["docker-hub", { push_data: { tag: "latest" }, repository: { repo_name: "alice/api", repo_url: "https://hub.docker.com/r/alice/api" } }],
  ["arr", { eventType: "Grab", instanceName: "Sonarr", series: { title: "Show" } }],
  ["overseerr", { notification_type: "MEDIA_APPROVED", subject: "Movie", media: {} }],
  ["supabase", { type: "INSERT", table: "orders", schema: "public", record: { id: 1 }, old_record: null }],
  ["better-stack", { data: { type: "incident", attributes: { name: "api", cause: "Timeout", started_at: "2026-01-01T00:00:00Z" } } }],
  ["graylog", { event_definition_id: "abc123", event_definition_title: "Errors", event: { message: "x", priority: 3 } }],
  ["jenkins", { name: "build", build: { number: 7, phase: "COMPLETED", status: "FAILURE" } }],
  ["datadog", { id: "1", title: "[Triggered] CPU", body: "high", event_type: "query_alert_monitor", last_updated: "1794650100000", org: { id: "1", name: "Acme" } }],
  ["cloudflare", { name: "Origin health", policy_name: "Origin health", text: "Unhealthy", ts: 1794650100, alert_event: "ALERT_STATE_EVENT_START" }],
  ["grafana", { orgId: 1, status: "firing", groupKey: "k", alerts: [] }],
  ["alertmanager", { status: "firing", groupKey: "k", alerts: [] }],
];

describe("source registry", () => {
  it("covers every registered source", () => {
    expect(new Set(CASES.map(([id]) => id))).toEqual(new Set(SOURCES.map((s) => s.id)));
  });

  it.each(CASES)("routes %s payloads to the right source", (id, body, headers = {}) => {
    expect(SOURCES.find((s) => s.detect(body, headers))?.id).toBe(id);
  });

  it.each(CASES)("%s produces clean output", (_id, body, headers = {}) => {
    const result = extractAuto(body, headers);
    expect(result?.title).toBeTruthy();
    expect(`${result?.title} ${result?.message} ${result?.tags.join(",")}`).not.toMatch(
      /undefined|null|\[object Object\]|NaN/
    );
    expect(result?.priority === null || Number.isInteger(result?.priority)).toBe(true);
  });

  it("leaves generic payloads to the heuristic", () => {
    expect(extractAuto({ title: "Hi", message: "Yo" }, {})).toBeNull();
    expect(extractAuto({ text: "hello", priority: 3 }, {})).toBeNull();
  });

  it("ignores prototype keys in lookups", () => {
    const result = extractAuto(
      { action: "created", data: { issue: { title: "E", level: "constructor" } } },
      { "sentry-hook-resource": "issue" }
    );
    expect(result?.priority).toBeNull();
  });
});
