import { describe, it, expect } from "vitest";
import { SOURCES } from "@/lib/webhook-extract/sources";
import { cursorAgentsSource } from "@/lib/webhook-extract/sources/cursor-agents";

// Payloads and headers from https://docs.grok.com/build/agents-window/cloud-agent/api/webhooks
const headers = {
  "user-agent": "Cursor-Agent-Webhook/1.0",
  "x-webhook-signature": "sha256=abc",
  "x-webhook-id": "d1",
  "x-webhook-event": "statusChange",
};
const agent = (status = "FINISHED") => ({
  event: "statusChange",
  timestamp: "2024-01-15T10:30:00Z",
  id: "bc_abc123",
  status,
  source: { repository: "https://github.com/your-org/your-repo", ref: "main" },
  target: {
    url: "https://cursor.com/agents?id=bc_abc123",
    branchName: "cursor/add-readme-1234",
    prUrl: "https://github.com/your-org/your-repo/pull/1234",
  },
  summary: "Added README.md with installation instructions",
});
const chatRun = {
  event: "statusChange",
  timestamp: "2026-04-13T18:45:00Z",
  id: "bc-00000000-0000-0000-0000-000000000003",
  runId: "run-00000000-0000-0000-0000-000000000002",
  status: "FINISHED",
  chat: {
    id: "bc-00000000-0000-0000-0000-000000000003",
    projectId: "bc-00000000-0000-0000-0000-000000000001",
    conversationKey: "support-ticket-4821",
  },
};

describe("cursorAgentsSource", () => {
  it("detects by user agent, or by the statusChange body", () => {
    expect(cursorAgentsSource.detect(agent(), headers)).toBe(true);
    expect(cursorAgentsSource.detect(agent(), {})).toBe(true);
    expect(cursorAgentsSource.detect(chatRun, {})).toBe(true);
    expect(cursorAgentsSource.detect({ event: "statusChange", id: "x1", status: "FINISHED" }, {})).toBe(false);
  });

  it("does not claim other vendors, and no other source claims it", () => {
    for (const [body, h] of [
      [{ object: "event", id: "evt_1", type: "response.completed", data: { id: "resp_1" } }, { "user-agent": "OpenAI/1.0" }],
      [{ object: "event", type: "charge.succeeded", data: { object: {} } }, {}],
      [{ type: "event", id: "whe_1", data: { type: "session.status_idled", id: "sesn_1" } }, {}],
      [{ type: "INSERT", table: "orders", schema: "public", record: { id: 1 }, old_record: null }, {}],
    ] as const) {
      expect(cursorAgentsSource.detect(body, h)).toBe(false);
    }
    const others = SOURCES.filter((s) => s.id !== cursorAgentsSource.id);
    expect(others.filter((s) => s.detect(agent(), headers)).map((s) => s.id)).toEqual([]);
    expect(others.filter((s) => s.detect(chatRun, {})).map((s) => s.id)).toEqual([]);
  });

  it("formats a finished agent", () => {
    expect(cursorAgentsSource.extract(agent(), headers)).toEqual({
      title: "Cursor - your-org/your-repo",
      message: [
        "Added README.md with installation instructions",
        "https://github.com/your-org/your-repo/pull/1234",
        "https://cursor.com/agents?id=bc_abc123",
      ].join("\n"),
      priority: 2,
      tags: ["ai-agent", "cursor", "completed"],
    });
  });

  it("maps ERROR to a failure and keeps unknown statuses in the title", () => {
    expect(cursorAgentsSource.extract(agent("ERROR"), headers)).toMatchObject({
      priority: 4,
      tags: ["ai-agent", "cursor", "error"],
    });
    expect(cursorAgentsSource.extract(agent("RUNNING"), headers)).toMatchObject({
      title: "Cursor - your-org/your-repo: RUNNING",
      priority: null,
      tags: ["ai-agent", "cursor"],
    });
  });

  it("formats a project chat run, which has no summary", () => {
    expect(cursorAgentsSource.extract(chatRun, headers)).toEqual({
      title: "Cursor - support-ticket-4821",
      message: "Agent finished",
      priority: 2,
      tags: ["ai-agent", "cursor", "completed"],
    });
  });

  it("does not throw on a malformed payload", () => {
    expect(cursorAgentsSource.extract({ status: 1, source: "x", target: [], summary: {} }, headers)).toEqual({
      title: "Cursor",
      message: "",
      priority: null,
      tags: ["ai-agent", "cursor"],
    });
  });
});
