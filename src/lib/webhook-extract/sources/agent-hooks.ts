// Coding-agent hook input, POSTed as is: Claude Code HTTP hooks (https://code.claude.com/docs/en/hooks),
// or Codex / Gemini CLI hook scripts piping their stdin JSON through curl. All carry
// { session_id, transcript_path, cwd, hook_event_name, ... }. Gemini CLI adds `timestamp`; Codex
// adds `model` and `turn_id`; Claude Code 2.1 also sends `model` (a Claude model id) on Stop.
// Mapped to the conventions in the docs (ai-agents): 2 = finished, 3 = needs input,
// 4 = blocked or failed. transcript_path is a local file path and never goes into the message.

import { excerpt, lines, lookup, str, tags, type AutoResult, type AutoSource, type Body } from "./util";

type State = { state: string; priority: number };

const COMPLETED: State = { state: "completed", priority: 2 };
const WAITING: State = { state: "waiting", priority: 3 };
const PERMISSION: State = { state: "permission", priority: 4 };

const EVENTS: Record<string, State> = {
  Stop: COMPLETED, // Claude Code, Codex
  AfterAgent: COMPLETED, // Gemini CLI
  StopFailure: { state: "error", priority: 4 },
  PermissionRequest: PERMISSION,
};

// Notification hooks: Claude Code notification_type, Gemini CLI's "ToolPermission".
const NOTIFICATIONS: Record<string, State> = {
  permission_prompt: PERMISSION,
  ToolPermission: PERMISSION,
  idle_prompt: WAITING,
  agent_needs_input: WAITING,
  elicitation_dialog: WAITING,
  elicitation_url_dialog: WAITING,
};

type Agent = { name: string; tag: string };

const AGENTS = {
  "claude-code": { name: "Claude Code", tag: "claude-code" },
  codex: { name: "Codex", tag: "codex" },
  "gemini-cli": { name: "Gemini CLI", tag: "gemini-cli" },
} satisfies Record<string, Agent>;

// ponytail: heuristic; the payloads carry no agent name. Wrong for Claude Code behind a gateway
// that renames models: choosing the agent as the webhook's source skips the guess.
function guessAgent(body: Body): Agent {
  if (str(body, "timestamp")) return AGENTS["gemini-cli"];
  // Codex's own extension, on every turn-scoped event.
  if (str(body, "turn_id")) return AGENTS.codex;
  // Without it only a session start is ambiguous (both send `model` there): go by the name.
  // Claude Code also sends `model` on later events, with any backend's model id.
  const model = str(body, "model").toLowerCase();
  const codexStart = str(body, "hook_event_name") === "SessionStart" && model && !model.includes("claude");
  return codexStart ? AGENTS.codex : AGENTS["claude-code"];
}

function agentHook(body: Body, named?: Agent): AutoResult {
  const event = str(body, "hook_event_name");
  const { name, tag } = named ?? guessAgent(body);
  const project = str(body, "cwd").split(/[\\/]/).filter(Boolean).pop() ?? "";
  const mapped =
    event === "Notification"
      ? lookup(NOTIFICATIONS, str(body, "notification_type"))
      : lookup(EVENTS, event);

  const error = str(body, "error");
  const tool = str(body, "tool_name");
  const message =
    str(body, "message") ||
    (event === "StopFailure" && error ? lines(error, str(body, "error_details")) : "") ||
    excerpt(str(body, "last_assistant_message") || str(body, "prompt_response")) ||
    (event === "PermissionRequest" && tool ? `Permission for ${tool}` : "") ||
    // Never empty: an empty message is replaced by a dump of the payload, which holds the
    // prompt, tool input and output and the transcript path.
    (tool ? `${event}: ${tool}` : event);

  return {
    title: `${name}${project ? ` - ${project}` : ""}${mapped ? "" : `: ${event}`}`,
    message,
    priority: mapped?.priority ?? null,
    tags: tags("ai-agent", tag, mapped?.state ?? ""),
  };
}

const isHook = (body: Body) => Boolean(str(body, "hook_event_name")) && Boolean(str(body, "session_id"));

export const agentHooksSource: AutoSource = {
  id: "agent-hooks",
  detect: isHook,
  extract: (body) => agentHook(body),
};

// Never auto-detected: chosen on the webhook, where the user names the agent and the guess is skipped.
export const namedAgentSources: AutoSource[] = Object.entries(AGENTS).map(([id, named]) => ({
  id,
  detect: isHook,
  extract: (body) => agentHook(body, named),
}));
