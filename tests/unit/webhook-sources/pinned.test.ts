import { describe, it, expect } from "vitest";
import { SOURCES, sourceById } from "@/lib/webhook-extract/sources";
import { SOURCE_OPTIONS } from "@/lib/webhook-extract/sources/meta";
import { extractAuto } from "@/lib/webhook-extract/auto";
import { extractFromPayload } from "@/lib/webhook-extract";

// Gitea sends both headers, so auto-detection (order: gitea, github) answers "gitea".
const forgeBody = { action: "opened", repository: { full_name: "a/b" }, issue: { number: 1, title: "Bug" } };
const forgeHeaders = { "x-gitea-event": "issues", "x-github-event": "issues" };

const hook = { session_id: "s1", cwd: "/home/u/my-app", hook_event_name: "Stop", last_assistant_message: "Done." };

describe("source chosen on the webhook", () => {
  it("replaces detection order", () => {
    expect(extractAuto(forgeBody, forgeHeaders)).toEqual(sourceById("gitea")?.extract(forgeBody, forgeHeaders));
    expect(extractAuto(forgeBody, forgeHeaders, "github")).toEqual(
      sourceById("github")?.extract(forgeBody, forgeHeaders)
    );
  });

  it("leaves a payload that is not from that source to the generic detection", () => {
    expect(extractAuto({ title: "Hi", message: "manual test" }, {}, "stripe")).toBeNull();
    // Not claimed by another source either: the choice is exclusive.
    expect(extractAuto(forgeBody, forgeHeaders, "stripe")).toBeNull();
  });

  it("falls back to detection for an id this version does not know", () => {
    expect(extractAuto(forgeBody, forgeHeaders, "removed-source")).toEqual(extractAuto(forgeBody, forgeHeaders));
  });

  it("names the coding agent instead of guessing it", () => {
    // `turn_id` makes the guess say Codex; without it the guess says Claude Code.
    const withModel = { ...hook, turn_id: "turn_1" };
    expect(extractAuto(withModel, {})?.tags).toContain("codex");
    expect(extractAuto(withModel, {}, "claude-code")).toMatchObject({
      title: "Claude Code - my-app",
      tags: ["ai-agent", "claude-code", "completed"],
    });
    expect(extractAuto(hook, {}, "codex")?.title).toBe("Codex - my-app");
    expect(extractAuto(hook, {}, "gemini-cli")?.tags).toContain("gemini-cli");
    expect(extractAuto({ title: "Hi" }, {}, "claude-code")).toBeNull();
  });

  it("is passed through by extractFromPayload in auto mode only", () => {
    const templates = { titleTemplate: null, messageTemplate: null, tagsTemplate: null, priorityTemplate: null };
    const input = { body: hook, headers: {}, templates, source: "codex" };
    expect(extractFromPayload({ ...input, mode: "auto" }).title).toBe("Codex - my-app");
    expect(extractFromPayload({ ...input, mode: "none" }).title).not.toBe("Codex - my-app");
  });
});

describe("source options", () => {
  it("lists every selectable source exactly once, and only known ones", () => {
    const ids = SOURCE_OPTIONS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(sourceById(id), id).toBeDefined();
    // agent-hooks is the guessing variant; its three named agents are listed instead.
    const expected = [...SOURCES.map((s) => s.id).filter((id) => id !== "agent-hooks"), "claude-code", "codex", "gemini-cli"];
    expect([...ids].sort()).toEqual(expected.sort());
  });
});
