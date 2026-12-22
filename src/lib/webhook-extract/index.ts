import { pickForwardHeaders } from "@/lib/forward-headers";
import { resolveTemplate } from "./template";
import { clampPriority, extractHeuristic } from "./heuristic";
import { extractAuto } from "./auto";
import { cut } from "./sources/util";
import type { ExtractMode } from "./mode";

interface WebhookTemplates {
  titleTemplate: string | null;
  messageTemplate: string | null;
  tagsTemplate: string | null;
  priorityTemplate: string | null;
}

interface ExtractInput {
  body: Record<string, unknown>;
  headers: Record<string, string>;
  /** "auto": known-source formatting, "none": generic heuristic only, "template": use `templates`. */
  mode: ExtractMode;
  /** "auto" only: the sender chosen on the webhook, or null to detect it. */
  source?: string | null;
  templates: WebhookTemplates;
  /** Pre-normalized title/message (e.g. from a Slack-compatible payload) used instead of the generic heuristic guess when there's no template. */
  fallback?: { title: string | null; message: string };
}

interface ExtractResult {
  title: string | null;
  message: string;
  priority: number | null;
  tags: string[];
}

const TITLE_MAX = 200;
const MESSAGE_MAX = 4000;
const JSON_FALLBACK_INDENT = 2;
// Channels reject an empty text and print the title next to the message, so repeating the title
// here would show it twice.
const NO_DETAILS = "No further details.";
// Neither a text nor a title, for example a heartbeat ping with an empty body.
const EMPTY_MESSAGE = "Empty message received.";

/**
 * Header values arrive as one character per byte (latin1). Senders write UTF-8, so
 * "Prüfung" would read "PrÃ¼fung". A value that is not valid UTF-8 is kept as is.
 */
function decodeHeader(value: string): string {
  if (!/[\x80-\xff]/.test(value) || /[^\x00-\xff]/.test(value)) return value;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(value, "latin1"));
  } catch {
    return value;
  }
}

function buildContext(
  body: Record<string, unknown>,
  headers: Record<string, string>
): Record<string, unknown> {
  // `$headers` is a reserved key: the `$` prefix is not valid in template
  // placeholders (only a leading `$headers` is), but `body` fields are spread first so
  // a literal `$headers` key in the body would still be shadowed here. Using
  // a reserved key makes the collision intentional rather than accidental.
  // Same picker as the Forward channel: no credentials, session or infra headers.
  const picked = Object.entries(pickForwardHeaders(headers));
  return { ...body, $headers: Object.fromEntries(picked.map(([k, v]) => [k, decodeHeader(v)])) };
}

function resolveOrEmpty(
  template: string | null,
  context: Record<string, unknown>,
  maxLength?: number
): string {
  if (!template) return "";
  return resolveTemplate(template, context, maxLength);
}

function parseTags(value: string): string[] {
  return value.split(",");
}

// Same limits as test messages sent from the UI.
export const MAX_TAGS = 20;
export const MAX_TAG_LENGTH = 50;

/** One normalizer for every tag source (payload, template, X-Tags): trimmed, non-empty, unique, capped. */
export function normalizeTags(tags: readonly string[]): string[] {
  const out = new Set<string>();
  for (const raw of tags) {
    if (out.size === MAX_TAGS) break;
    const tag = cut(raw.trim(), MAX_TAG_LENGTH).trimEnd();
    if (tag) out.add(tag);
  }
  return [...out];
}

function parsePriority(value: string): number | null {
  return clampPriority(Number(value));
}

const NO_TEMPLATES: WebhookTemplates = {
  titleTemplate: null,
  messageTemplate: null,
  tagsTemplate: null,
  priorityTemplate: null,
};

function stringifyBody(body: Record<string, unknown>): string {
  // The receiver rejects bodies nested deeper than it can stringify; this
  // guards other callers, where a RangeError would otherwise be a 500.
  try {
    return JSON.stringify(body, null, JSON_FALLBACK_INDENT);
  } catch {
    return "";
  }
}

function finalize(result: ExtractResult): ExtractResult {
  const title = result.title?.trim() ? cut(result.title, TITLE_MAX) : null;
  const message = cut(result.message, MESSAGE_MAX);
  return {
    title,
    // Most channels refuse a blank text, so the delivery would fail for good.
    message: message.trim() ? message : title ? NO_DETAILS : EMPTY_MESSAGE,
    priority: result.priority,
    tags: normalizeTags(result.tags),
  };
}

export function extractFromPayload(input: ExtractInput): ExtractResult {
  const { body, headers, mode, fallback } = input;

  if (mode === "auto") {
    const auto = extractAuto(body, headers, input.source);
    // An empty message is never replaced by the payload: a formatter leaves out personal data on purpose.
    if (auto) return finalize(auto);
  }

  const templates = mode === "template" ? input.templates : NO_TEMPLATES;
  const context = buildContext(body, headers);

  const templatedTitle = resolveOrEmpty(templates.titleTemplate, context, TITLE_MAX);
  const templatedMessage = resolveOrEmpty(templates.messageTemplate, context);
  const templatedTags = resolveOrEmpty(templates.tagsTemplate, context);
  const templatedPriority = resolveOrEmpty(templates.priorityTemplate, context);

  // The heuristic walks the whole body guessing at fields - skip it when
  // templates (plus, for title/message, the Slack fallback) already cover
  // everything, since it's wasted work on the hot webhook-receiving path.
  const needsHeuristic =
    (!templatedTitle && !fallback?.title) ||
    (!templatedMessage && !fallback?.message) ||
    !templatedTags ||
    !templatedPriority;
  const heuristic = needsHeuristic ? extractHeuristic(body) : null;

  const title = templatedTitle || fallback?.title || heuristic?.title || null;
  const message = templatedMessage || fallback?.message || heuristic?.message || stringifyBody(body);
  const tags = templatedTags ? parseTags(templatedTags) : (heuristic?.tags ?? []);
  const priority = templatedPriority
    ? parsePriority(templatedPriority)
    : (heuristic?.priority ?? null);

  return finalize({ title, message, priority, tags });
}

/** Extracts notification fields from a non-JSON (e.g. text/plain) webhook body via X-Title/X-Priority/X-Tags headers. */
export function extractFromText(
  rawBody: string,
  headers: { get(name: string): string | null }
): ExtractResult {
  const title = decodeHeader(headers.get("x-title") ?? "") || null;
  const priorityHeader = headers.get("x-priority");
  const priority = priorityHeader ? clampPriority(parseInt(priorityHeader, 10)) : null;
  const tagsHeader = headers.get("x-tags");
  const tags = tagsHeader ? parseTags(decodeHeader(tagsHeader)) : [];

  return finalize({ title, message: rawBody, priority, tags });
}
