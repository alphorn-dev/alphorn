import { describe, it, expect } from "vitest";
import { SOURCES } from "@/lib/webhook-extract/sources";
import { geminiSource } from "@/lib/webhook-extract/sources/gemini";

// Envelope and event catalog from https://aistudio.google.com/docs/webhooks
const headers = { "webhook-id": "msg_1", "webhook-timestamp": "1769083200", "webhook-signature": "v1,abc" };
const event = (type: string, data: Record<string, unknown> = { id: "batch_123456" }) => ({
  type,
  version: "v1",
  timestamp: "2026-01-22T12:00:00Z",
  data,
});
const succeeded = event("batch.succeeded", { id: "batch_123456", output_file_uri: "gs://my-bucket/results.jsonl" });

describe("geminiSource", () => {
  it("detects the v1 envelope with a catalog event type", () => {
    expect(geminiSource.detect(succeeded, headers)).toBe(true);
    expect(geminiSource.detect(succeeded, {})).toBe(true);
    expect(geminiSource.detect(event("batch.unknown"), {})).toBe(false);
    expect(geminiSource.detect({ ...succeeded, version: "v2" }, {})).toBe(false);
    expect(geminiSource.detect({ ...succeeded, data: "x" }, {})).toBe(false);
    expect(geminiSource.detect(event("constructor"), {})).toBe(false);
  });

  it("does not claim other vendors, and no other source claims it", () => {
    for (const [body, h] of [
      [{ object: "event", id: "evt_1", type: "response.completed", data: { id: "resp_1" } }, { "user-agent": "OpenAI/1.0" }],
      [{ object: "event", type: "charge.succeeded", data: { object: {} } }, {}],
      [{ type: "event", id: "whe_1", data: { type: "session.status_idled", id: "sesn_1" } }, {}],
      [{ type: "INSERT", table: "orders", schema: "public", record: { id: 1 }, old_record: null }, {}],
    ] as const) {
      expect(geminiSource.detect(body, h)).toBe(false);
    }
    const others = SOURCES.filter((s) => s.id !== geminiSource.id);
    expect(others.filter((s) => s.detect(succeeded, headers)).map((s) => s.id)).toEqual([]);
  });

  it("formats a succeeded batch with its output file", () => {
    expect(geminiSource.extract(succeeded, headers)).toEqual({
      title: "Gemini: batch succeeded",
      message: "gs://my-bucket/results.jsonl",
      priority: 2,
      tags: ["gemini", "batch"],
    });
  });

  it("formats a failed batch with its error", () => {
    const failed = event("batch.failed", { id: "batch_1", error_code: "INVALID_ARGUMENT", error_message: "Bad input file" });
    expect(geminiSource.extract(failed, headers)).toEqual({
      title: "Gemini: batch failed",
      message: "Bad input file\nINVALID_ARGUMENT",
      priority: 4,
      tags: ["gemini", "batch"],
    });
  });

  it("maps every catalog event to a priority", () => {
    for (const [type, priority] of [
      ["batch.succeeded", 2],
      ["batch.cancelled", 2],
      ["batch.expired", 4],
      ["batch.failed", 4],
      ["interaction.requires_action", 3],
      ["interaction.completed", 2],
      ["interaction.failed", 4],
      ["interaction.cancelled", 2],
      ["video.generated", 2],
    ] as const) {
      expect(geminiSource.extract(event(type), headers).priority, type).toBe(priority);
    }
    expect(geminiSource.extract(event("interaction.requires_action", { id: "int_1" }), headers)).toMatchObject({
      title: "Gemini: interaction requires action",
      message: "int_1",
      tags: ["gemini", "interaction"],
    });
  });

  it("does not throw on a malformed payload", () => {
    expect(geminiSource.extract({ type: 1, data: "x" }, headers)).toEqual({
      title: "Gemini: event",
      message: "",
      priority: null,
      tags: ["gemini"],
    });
  });
});
