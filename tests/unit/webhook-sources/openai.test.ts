import { describe, it, expect } from "vitest";
import { openaiSource } from "@/lib/webhook-extract/sources/openai";

// Request from https://developers.openai.com/api/docs/guides/webhooks
const headers = {
  "user-agent": "OpenAI/1.0 (+https://platform.openai.com/docs/webhooks)",
  "webhook-id": "wh_685342e6c53c8190a1be43f081506c52",
  "webhook-timestamp": "1750287078",
  "webhook-signature": "v1,K5oZfzN95Z9UVu1EsfQmfVNQhnkZ2pj9o9NDN/H/pI4=",
};
const event = (type: string, data: Record<string, unknown> = { id: "batch_abc123" }) => ({
  object: "event",
  id: "evt_685343a1381c819085d44c354e1b330e",
  type,
  created_at: 1750287018,
  data,
});

describe("openaiSource", () => {
  it("detects OpenAI by user agent, or by its wh_ delivery id plus the thin event shape", () => {
    expect(openaiSource.detect(event("batch.failed"), headers)).toBe(true);
    expect(openaiSource.detect(event("batch.failed"), { "webhook-id": headers["webhook-id"] })).toBe(true);
    // No user agent and no wh_ id: other Standard Webhooks senders use the same headers.
    expect(openaiSource.detect(event("batch.failed"), { "webhook-id": "msg_1" })).toBe(false);
    expect(openaiSource.detect(event("batch.failed"), {})).toBe(false);
    // Stripe and Perplexity envelopes.
    const wh = { "webhook-id": "wh_1" };
    expect(openaiSource.detect(event("charge.failed", { id: "ch_1", object: {} }), wh)).toBe(false);
    expect(openaiSource.detect(event("monitor.changes.detected", { monitor: {}, run: {} }), wh)).toBe(false);
    expect(openaiSource.detect({ title: "Hi" }, { "user-agent": "curl/8" })).toBe(false);
  });

  it("formats a failed batch", () => {
    expect(openaiSource.extract(event("batch.failed"), headers)).toEqual({
      title: "OpenAI: batch failed",
      message: "batch_abc123",
      priority: 4,
      tags: ["openai", "batch"],
    });
  });

  it("maps event types to priorities", () => {
    for (const [type, priority] of [
      ["safety.deactivation_issued", 5],
      ["safety.warning_issued", 4],
      ["safety.alert.created", 4],
      ["safety.org_alert.created", 4],
      ["response.failed", 4],
      ["fine_tuning.job.failed", 4],
      ["eval.run.failed", 4],
      ["batch.expired", 4],
      ["health.alert.triggered", 4],
      ["response.incomplete", 3],
      ["response.completed", 2],
      ["batch.cancelled", 2],
      ["fine_tuning.job.succeeded", 2],
      ["eval.run.canceled", 2],
      ["health.alert.resolved", 2],
      ["realtime.call.incoming", null],
      ["live.transport.connected", null],
      ["something.new", null],
    ] as const) {
      expect(openaiSource.extract(event(type), headers).priority, type).toBe(priority);
    }
  });

  it("titles multi-segment types and uses the call or session id for call events", () => {
    expect(openaiSource.extract(event("fine_tuning.job.succeeded", { id: "ftjob_1" }), headers)).toMatchObject({
      title: "OpenAI: fine tuning job succeeded",
      message: "ftjob_1",
      tags: ["openai", "fine_tuning"],
    });
    expect(openaiSource.extract(event("realtime.call.incoming", { call_id: "rtc_1", sip_headers: [] }), headers).message).toBe("rtc_1");
    expect(openaiSource.extract(event("live.transport.connected", { session_id: "sess_1", type: "webrtc" }), headers).message).toBe("sess_1");
  });

  it("does not throw on a malformed payload", () => {
    expect(openaiSource.extract({ type: 1, data: "x" }, headers)).toEqual({
      title: "OpenAI: event",
      message: "",
      priority: null,
      tags: ["openai"],
    });
  });
});
