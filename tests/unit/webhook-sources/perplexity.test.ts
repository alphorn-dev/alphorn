import { describe, it, expect } from "vitest";
import { SOURCES } from "@/lib/webhook-extract/sources";
import { perplexitySource } from "@/lib/webhook-extract/sources/perplexity";

// Example event from https://docs.perplexity.ai/docs/monitors/overview (Webhook notifications)
const headers = {
  "webhook-id": "evt_0123456789abcdef0123456789abcdef",
  "webhook-timestamp": "1794301230",
  "webhook-signature": "v1,abc",
};
const monitor = { id: "mon_01", name: "Battery recycling research", status: "active", metadata: {} };
const run = {
  id: "run_01",
  object: "monitor.run",
  monitor_id: "mon_01",
  trigger: "schedule",
  status: "succeeded",
  window: { from: "2026-11-09T09:00:00Z", to: "2026-11-10T09:00:00Z" },
  counts: { candidates: 1, changes: 1, errors: 0 },
  usage: { fetched_urls: 0, cost: { total_cost: 0.001, currency: "USD" } },
  changes: [
    {
      id: "chg_0123456789abcdef0123456789abcdef",
      type: "search_result",
      url: "https://example.com/research/battery-recycling",
      title: "A new battery recycling process",
      confidence: 0.91,
    },
  ],
  target_errors: [],
  created_at: "2026-11-10T09:00:00Z",
  finished_at: "2026-11-10T09:00:30Z",
};
const event = (type: string, data: Record<string, unknown> = { monitor, run }) => ({
  id: "evt_0123456789abcdef0123456789abcdef",
  object: "event",
  type,
  timestamp: "2026-11-10T09:00:30Z",
  data,
});

describe("perplexitySource", () => {
  it("detects monitor events by body", () => {
    expect(perplexitySource.detect(event("monitor.changes.detected"), headers)).toBe(true);
    expect(perplexitySource.detect(event("monitor.webhook.test", { monitor }), {})).toBe(true);
    expect(perplexitySource.detect(event("monitor.paused", { monitor: "x" }), {})).toBe(false);
  });

  it("does not claim other vendors, and no other source claims it", () => {
    for (const [body, h] of [
      [{ object: "event", id: "evt_1", type: "response.completed", data: { id: "resp_1" } }, { "user-agent": "OpenAI/1.0" }],
      [{ object: "event", type: "charge.succeeded", data: { object: {} } }, {}],
      [{ type: "event", id: "whe_1", data: { type: "session.status_idled", id: "sesn_1" } }, {}],
      [{ type: "INSERT", table: "orders", schema: "public", record: { id: 1 }, old_record: null }, {}],
    ] as const) {
      expect(perplexitySource.detect(body, h)).toBe(false);
    }
    const others = SOURCES.filter((s) => s.id !== perplexitySource.id);
    for (const type of ["monitor.changes.detected", "monitor.webhook.test"]) {
      expect(others.filter((s) => s.detect(event(type), headers)).map((s) => s.id), type).toEqual([]);
    }
  });

  it("formats detected changes with titles and URLs", () => {
    expect(perplexitySource.extract(event("monitor.changes.detected"), headers)).toEqual({
      title: "Battery recycling research: 1 change",
      message: "A new battery recycling process\nhttps://example.com/research/battery-recycling",
      priority: 3,
      tags: ["perplexity", "monitor.changes.detected"],
    });
  });

  it("caps the change list", () => {
    const changes = Array.from({ length: 15 }, (_, i) => ({ title: `T${i}`, url: `https://e.com/${i}` }));
    const r = perplexitySource.extract(event("monitor.changes.detected", { monitor, run: { ...run, counts: { changes: 15 }, changes } }), headers);
    expect(r.title).toBe("Battery recycling research: 15 changes");
    expect(r.message.split("\n")).toHaveLength(20);
  });

  it("maps events to priorities", () => {
    const noChanges = { ...run, counts: { candidates: 0, changes: 0, errors: 0 }, changes: [] };
    expect(perplexitySource.extract(event("monitor.run.completed", { monitor, run: noChanges }), headers)).toEqual({
      title: "Battery recycling research: run completed",
      message: "",
      priority: 2,
      tags: ["perplexity", "monitor.run.completed"],
    });
    expect(perplexitySource.extract(event("monitor.created"), headers).priority).toBe(2);
    expect(perplexitySource.extract(event("monitor.webhook.test", { monitor }), headers)).toEqual({
      title: "Battery recycling research: webhook test",
      message: "",
      priority: 1,
      tags: ["perplexity", "monitor.webhook.test"],
    });
    const paused = { ...monitor, status: "paused", pause_reason: "source_failing" };
    expect(perplexitySource.extract(event("monitor.paused", { monitor: paused }), headers)).toEqual({
      title: "Battery recycling research: paused",
      message: "source_failing",
      priority: 4,
      tags: ["perplexity", "monitor.paused"],
    });
    const failed = { ...noChanges, status: "failed", error: { code: "source_failed", message: "All sources failed" } };
    expect(perplexitySource.extract(event("monitor.run.completed", { monitor, run: failed }), headers)).toMatchObject({
      title: "Battery recycling research: run failed",
      message: "All sources failed",
      priority: 4,
    });
  });

  it("does not throw on a malformed payload", () => {
    expect(perplexitySource.extract({ type: 1, data: { monitor: 1, run: { changes: "x", counts: [] } } }, headers)).toEqual({
      title: "Perplexity monitor: event",
      message: "",
      priority: null,
      tags: ["perplexity"],
    });
  });
});
