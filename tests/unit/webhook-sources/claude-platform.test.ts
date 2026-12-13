import { describe, it, expect } from "vitest";
import { claudePlatformSource } from "@/lib/webhook-extract/sources/claude-platform";

// Shape from https://platform.claude.com/docs/en/managed-agents/webhooks
const event = (type: string, id = "sesn_01XYZ") => ({
  type: "event",
  id: "whe_9d5c1f7e",
  created_at: "2026-03-18T14:05:22Z",
  data: { type, id, organization_id: "8a3d2f1e", workspace_id: "c7b0e4d9" },
});

const headers = { "webhook-id": "whe_9d5c1f7e", "webhook-timestamp": "1773842722", "webhook-signature": "v1,abc" };

describe("claudePlatformSource", () => {
  it("detects Claude Platform events by body and nothing else", () => {
    expect(claudePlatformSource.detect(event("session.status_idled"), headers)).toBe(true);
    expect(claudePlatformSource.detect(event("session.status_idled"), {})).toBe(true);
    expect(
      claudePlatformSource.detect(
        { object: "event", id: "evt_1", type: "response.completed", data: { id: "resp_1" } },
        headers,
      ),
    ).toBe(false);
    expect(claudePlatformSource.detect({ type: "event", id: "evt_1", data: { type: "x.y" } }, {})).toBe(false);
    expect(claudePlatformSource.detect({ type: "event", id: "whe_1", data: {} }, {})).toBe(false);
  });

  it("formats an idle session as needing input", () => {
    const r = claudePlatformSource.extract(event("session.status_idled"), headers);
    expect(r).toEqual({
      title: "Claude session idle (awaiting input)",
      message: "sesn_01XYZ",
      priority: 3,
      tags: ["claude", "session", "session.status_idled"],
    });
  });

  it.each([
    ["session.budget_reached", 4],
    ["session.status_terminated", 4],
    ["deployment_run.failed", 4],
    ["deployment.paused", 4],
    ["vault_credential.refresh_failed", 4],
    ["session.status_rescheduled", 3],
    ["deployment_run.succeeded", 2],
    ["session.outcome_evaluation_ended", 2],
    ["session.status_run_started", 1],
    ["agent.created", 1],
    ["memory_store.deleted", 1],
  ])("maps %s to priority %i", (type, priority) => {
    expect(claudePlatformSource.extract(event(type, "x_1"), {}).priority).toBe(priority);
  });

  it("gives other events a generic title with the resource and event tags", () => {
    const r = claudePlatformSource.extract(event("deployment_run.failed", "drun_1"), {});
    expect(r.title).toBe("Claude: deployment run failed");
    expect(r.message).toBe("drun_1");
    expect(r.tags).toEqual(["claude", "deployment_run", "deployment_run.failed"]);
  });

  it("does not throw on a malformed payload", () => {
    const body = { type: "event", id: "whe_1", data: { type: "constructor", id: 5 } };
    expect(claudePlatformSource.detect(body, {})).toBe(true);
    const r = claudePlatformSource.extract(body, {});
    expect(r.title).toBe("Claude: constructor");
    expect(r.message).toBe("");
    expect(r.priority).toBe(1);
  });

  it("gives a failure type it does not know yet priority 4, not the informational default", () => {
    const body = { type: "event", id: "whe_1", data: { type: "deployment_run.failed", id: "run_1" } };
    expect(claudePlatformSource.extract(body, {}).priority).toBe(4);
  });
});
