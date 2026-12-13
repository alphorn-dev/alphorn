import { describe, it, expect } from "vitest";
import { SOURCES } from "@/lib/webhook-extract/sources";
import { braintrustSource } from "@/lib/webhook-extract/sources/braintrust";

// Payloads from https://docs.braintrust.dev/observe/alerts#webhook-payloads
const organization = { id: "org_123", name: "your-organization" };
const project = { id: "proj_456", name: "your-project" };
const logAlert = (is_test = false) => ({
  organization,
  project,
  automation: {
    id: "c5b32408-8568-4bff-9299-8cdd56979b67",
    name: "High-Priority Factuality",
    description: "Alert on factuality scores for priority logs",
    event_type: "logs",
    btql_filter: "metadata.priority = 0 AND scores.Factuality < 0.9",
    interval_seconds: 3600,
    url: "https://braintrust.dev/app/your-org/p/your-project/configuration/alerts?aid=...",
  },
  details: {
    is_test,
    message: "High-Priority Factuality: 5 logs triggered this alert. You won't be notified again for at least 1 hour.",
    time_start: "2025-05-12T10:00:00.000Z",
    time_end: "2025-05-12T11:00:00.000Z",
    count: 5,
    related_logs_url: "https://braintrust.dev/app/your-org/p/your-project/traces?search=...",
  },
});
const windowAlert = (transition: string) => ({
  version: 1,
  organization,
  project,
  automation: {
    id: "c5b32408-8568-4bff-9299-8cdd56979b67",
    name: "Hourly Error Count",
    description: "Alert when error volume is high",
    event_type: "windowed",
    url: "https://braintrust.dev/app/your-org/p/your-project/configuration/alerts?aid=...",
  },
  details: {
    transition,
    value: 125,
    time_start: "2026-08-07T10:00:00.000Z",
    time_end: "2026-08-07T11:00:00.000Z",
    evaluation_error: null,
    evaluation_failure_count: null,
    message: "Hourly Error Count is firing for the evaluated window.",
  },
});
const envAlert = {
  organization,
  project,
  automation: {
    id: "c5b32408-8568-4bff-9299-8cdd56979b67",
    name: "Production Environment Changes",
    description: "Alert when production environment is updated",
    event_type: "environment_update",
  },
  details: {
    environment: { slug: "production" },
    object_type: "prompt",
    prompt: { id: "prompt_789", slug: "summarizer" },
    new_version: "8234923849293849...",
    action: "update",
  },
};

describe("braintrustSource", () => {
  it("detects every alert payload by shape", () => {
    expect(braintrustSource.detect(logAlert(), {})).toBe(true);
    expect(braintrustSource.detect(windowAlert("firing"), {})).toBe(true);
    expect(braintrustSource.detect(envAlert, {})).toBe(true);
    expect(braintrustSource.detect({ ...logAlert(), details: "x" }, {})).toBe(false);
  });

  it("does not claim other vendors, and no other source claims it", () => {
    for (const [body, h] of [
      [{ object: "event", id: "evt_1", type: "response.completed", data: { id: "resp_1" } }, { "user-agent": "OpenAI/1.0" }],
      [{ object: "event", type: "charge.succeeded", data: { object: {} } }, {}],
      [{ type: "event", id: "whe_1", data: { type: "session.status_idled", id: "sesn_1" } }, {}],
      [{ type: "INSERT", table: "orders", schema: "public", record: { id: 1 }, old_record: null }, {}],
    ] as const) {
      expect(braintrustSource.detect(body, h)).toBe(false);
    }
    const others = SOURCES.filter((s) => s.id !== braintrustSource.id);
    for (const body of [logAlert(), windowAlert("firing"), envAlert]) {
      expect(others.filter((s) => s.detect(body, {})).map((s) => s.id)).toEqual([]);
    }
  });

  it("formats a log alert", () => {
    expect(braintrustSource.extract(logAlert(), {})).toEqual({
      title: "High-Priority Factuality",
      message:
        "High-Priority Factuality: 5 logs triggered this alert. You won't be notified again for at least 1 hour.\n" +
        "https://braintrust.dev/app/your-org/p/your-project/traces?search=...",
      priority: 4,
      tags: ["braintrust", "your-project", "logs"],
    });
    expect(braintrustSource.extract(logAlert(true), {}).priority).toBe(1);
  });

  it("maps time window transitions", () => {
    for (const [transition, priority] of [
      ["firing", 4],
      ["renotify", 4],
      ["evaluation_failed", 4],
      ["scheduled", 3],
      ["recovery", 2],
      ["evaluation_recovered", 2],
      ["new", null],
    ] as const) {
      expect(braintrustSource.extract(windowAlert(transition), {}).priority, transition).toBe(priority);
    }
    expect(braintrustSource.extract(windowAlert("firing"), {})).toMatchObject({
      title: "Hourly Error Count",
      message:
        "Hourly Error Count is firing for the evaluated window.\n" +
        "https://braintrust.dev/app/your-org/p/your-project/configuration/alerts?aid=...",
      tags: ["braintrust", "your-project", "windowed"],
    });
  });

  it("describes an environment change", () => {
    expect(braintrustSource.extract(envAlert, {})).toEqual({
      title: "Production Environment Changes",
      message: "prompt summarizer update in production",
      priority: null,
      tags: ["braintrust", "your-project", "environment_update"],
    });
    const dataset = { ...envAlert.details, object_type: "dataset", prompt: undefined, dataset: { id: "d", name: "golden-set" }, action: "delete" };
    expect(braintrustSource.extract({ ...envAlert, details: dataset }, {}).message).toBe("dataset golden-set delete in production");
  });

  it("does not throw on a malformed payload", () => {
    expect(braintrustSource.extract({ automation: 1, details: { is_test: "yes", object_type: 2 } }, {})).toEqual({
      title: "Braintrust alert",
      message: "",
      priority: null,
      tags: ["braintrust"],
    });
  });
});
