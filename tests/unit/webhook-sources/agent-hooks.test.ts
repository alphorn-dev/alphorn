import { describe, it, expect } from "vitest";
import { extractFromPayload } from "@/lib/webhook-extract";
import { agentHooksSource } from "@/lib/webhook-extract/sources/agent-hooks";

// Hook inputs from https://code.claude.com/docs/en/hooks, the Codex hooks docs
// (adds `model`, `turn_id`) and the Gemini CLI hooks docs (adds `timestamp`).
const claude = (extra: Record<string, unknown>) => ({
  session_id: "abc123",
  transcript_path: "/Users/me/.claude/projects/x/00893aaf.jsonl",
  cwd: "/home/user/my-project",
  ...extra,
});
const codex = (extra: Record<string, unknown>) =>
  claude({ transcript_path: "/workspace/.codex/rollout.jsonl", model: "gpt-5.5", turn_id: "turn_1", ...extra });
const gemini = (extra: Record<string, unknown>) =>
  claude({ transcript_path: "/home/u/.gemini/tmp/chat.json", timestamp: "2026-12-13T10:00:00Z", ...extra });

describe("agentHooksSource", () => {
  it("detects hook payloads and nothing else", () => {
    expect(agentHooksSource.detect(claude({ hook_event_name: "Stop" }), {})).toBe(true);
    expect(agentHooksSource.detect(codex({ hook_event_name: "Stop" }), {})).toBe(true);
    expect(agentHooksSource.detect(gemini({ hook_event_name: "AfterAgent" }), {})).toBe(true);
    expect(
      agentHooksSource.detect({ object: "event", id: "evt_1", type: "response.completed", data: { id: "resp_1" } }, {}),
    ).toBe(false);
    expect(agentHooksSource.detect({ hook_event_name: "Stop" }, {})).toBe(false);
    expect(agentHooksSource.detect({ hook_event_name: "Stop", session_id: 1 }, {})).toBe(false);
  });

  it("formats a Claude Code permission prompt as priority 4", () => {
    const r = agentHooksSource.extract(
      claude({
        hook_event_name: "Notification",
        message: "Claude needs your permission",
        notification_type: "permission_prompt",
      }),
      {},
    );
    expect(r).toEqual({
      title: "Claude Code - my-project",
      message: "Claude needs your permission",
      priority: 4,
      tags: ["ai-agent", "claude-code", "permission"],
    });
    expect(r.message).not.toContain(".jsonl");
  });

  it.each([
    ["idle_prompt"],
    ["agent_needs_input"],
    ["elicitation_dialog"],
  ])("marks the %s notification as waiting", (type) => {
    const r = agentHooksSource.extract(
      claude({ hook_event_name: "Notification", message: "Claude is waiting", notification_type: type }),
      {},
    );
    expect(r.priority).toBe(3);
    expect(r.tags).toEqual(["ai-agent", "claude-code", "waiting"]);
  });

  it("formats Stop with the last assistant message", () => {
    const r = agentHooksSource.extract(
      claude({ hook_event_name: "Stop", last_assistant_message: `  ${"x".repeat(600)}  ` }),
      {},
    );
    expect(r.priority).toBe(2);
    expect(r.tags).toEqual(["ai-agent", "claude-code", "completed"]);
    expect(r.message).toBe(`${"x".repeat(500)}…`);
  });

  it("formats StopFailure with the error", () => {
    const r = agentHooksSource.extract(
      claude({
        hook_event_name: "StopFailure",
        error: "rate_limit",
        error_details: "429 Too Many Requests",
        last_assistant_message: "API Error: Rate limit reached",
      }),
      {},
    );
    expect(r.priority).toBe(4);
    expect(r.tags).toEqual(["ai-agent", "claude-code", "error"]);
    expect(r.message).toBe("rate_limit\n429 Too Many Requests");
  });

  it("formats a PermissionRequest with the tool", () => {
    const r = agentHooksSource.extract(
      claude({ hook_event_name: "PermissionRequest", tool_name: "Bash", tool_input: { command: "rm x" } }),
      {},
    );
    expect(r).toMatchObject({ priority: 4, message: "Permission for Bash", tags: ["ai-agent", "claude-code", "permission"] });
  });

  it("recognizes Codex by its model field", () => {
    const stop = agentHooksSource.extract(codex({ hook_event_name: "Stop", last_assistant_message: "Done." }), {});
    expect(stop).toEqual({
      title: "Codex - my-project",
      message: "Done.",
      priority: 2,
      tags: ["ai-agent", "codex", "completed"],
    });
    const perm = agentHooksSource.extract(codex({ hook_event_name: "PermissionRequest", tool_name: "Bash" }), {});
    expect(perm).toMatchObject({ priority: 4, tags: ["ai-agent", "codex", "permission"] });
  });

  it("recognizes Gemini CLI by its timestamp field", () => {
    const done = agentHooksSource.extract(
      gemini({ hook_event_name: "AfterAgent", prompt: "fix it", prompt_response: "Fixed." }),
      {},
    );
    expect(done).toEqual({
      title: "Gemini CLI - my-project",
      message: "Fixed.",
      priority: 2,
      tags: ["ai-agent", "gemini-cli", "completed"],
    });
    const perm = agentHooksSource.extract(
      gemini({ hook_event_name: "Notification", notification_type: "ToolPermission", message: "Allow write_file?" }),
      {},
    );
    expect(perm).toMatchObject({ priority: 4, message: "Allow write_file?", tags: ["ai-agent", "gemini-cli", "permission"] });
  });

  // Captured from Claude Code 2.1.346 (a Stop hook of type "http" posting to a local receiver),
  // home directory shortened. Unlike the docs say, Stop carries `model`.
  it("recognizes a real Claude Code Stop payload", () => {
    const real = {
      session_id: "30d83aa1-9de7-44b7-9d0e-826706a7ed87",
      transcript_path: "/home/user/.claude/projects/-tmp-my-test-app/30d83aa1-9de7-44b7-9d0e-826706a7ed87.jsonl",
      cwd: "/tmp/my-test-app",
      prompt_id: "3fbd597a-16da-4927-b724-b23697bd8099",
      permission_mode: "auto",
      effort: { level: "low" },
      model: "claude-haiku-5-5",
      context_window: { context_window_size: 1000000 },
      hook_event_name: "Stop",
      stop_hook_active: false,
      last_assistant_message: "OK",
      background_tasks: [],
      session_crons: [],
    };
    expect(agentHooksSource.detect(real, { "user-agent": "axios/1.15.2" })).toBe(true);
    expect(agentHooksSource.extract(real, {})).toEqual({
      title: "Claude Code - my-test-app",
      message: "OK",
      priority: 2,
      tags: ["ai-agent", "claude-code", "completed"],
    });
  });

  it("goes by the model name when both agents could have sent the event", () => {
    const start = (model: string) =>
      agentHooksSource.extract(claude({ hook_event_name: "SessionStart", model }), {}).title;
    expect(start("us.anthropic.claude-sonnet-5-5")).toBe("Claude Code - my-project: SessionStart");
    expect(start("some-model")).toBe("Codex - my-project: SessionStart");
  });

  it("gives non-notification events a plain title and no priority", () => {
    const r = agentHooksSource.extract(
      claude({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "ls" } }),
      {},
    );
    expect(r).toEqual({
      title: "Claude Code - my-project: PreToolUse",
      message: "PreToolUse: Bash",
      priority: null,
      tags: ["ai-agent", "claude-code"],
    });
  });

  it("never falls back to a dump of the payload (prompt, tool input, transcript path)", () => {
    const send = (extra: Record<string, unknown>) =>
      extractFromPayload({
        body: claude(extra),
        headers: {},
        mode: "auto",
        templates: { titleTemplate: null, messageTemplate: null, tagsTemplate: null, priorityTemplate: null },
      }).message;
    expect(send({ hook_event_name: "UserPromptSubmit", prompt: "the secret plan" })).toBe("UserPromptSubmit");
    expect(send({ hook_event_name: "PreToolUse", tool_name: "Write", tool_input: { content: "file body" } })).toBe(
      "PreToolUse: Write",
    );
    expect(send({ hook_event_name: "SessionStart" })).toBe("SessionStart");
  });

  it("labels Claude Code on a non-Anthropic backend correctly, and Codex by its turn id", () => {
    const title = (extra: Record<string, unknown>) =>
      agentHooksSource.extract(claude({ hook_event_name: "Stop", ...extra }), {}).title;
    expect(title({ model: "glm-4.6" })).toMatch(/^Claude Code/);
    expect(title({ model: "anthropic/claude-sonnet-5-5", turn_id: "turn_1" })).toMatch(/^Codex/);
  });

  it("does not throw on a malformed payload", () => {
    const body = {
      hook_event_name: "constructor",
      session_id: "s",
      cwd: 42,
      message: { nested: true },
      notification_type: "__proto__",
    };
    expect(agentHooksSource.detect(body, {})).toBe(true);
    const r = agentHooksSource.extract(body, {});
    expect(r).toEqual({ title: "Claude Code: constructor", message: "constructor", priority: null, tags: ["ai-agent", "claude-code"] });
  });

  it("handles Windows paths in cwd", () => {
    const r = agentHooksSource.extract(claude({ hook_event_name: "Stop", cwd: "C:\\Users\\me\\proj\\" }), {});
    expect(r.title).toBe("Claude Code - proj");
  });
});
