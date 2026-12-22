import { pickForwardHeaders } from "@/lib/forward-headers";
import { resolveTemplate } from "./template";
import { clampPriority, extractHeuristic } from "./heuristic";
import { extractAuto } from "./auto";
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

function buildContext(
  body: Record<string, unknown>,
  headers: Record<string, string>
): Record<string, unknown> {
  // `$headers` is a reserved key: the `$` prefix is not valid in template
  // placeholders ([a-zA-Z0-9_.] only), but `body` fields are spread first so
  // a literal `$headers` key in the body would still be shadowed here. Using
  // a reserved key makes the collision intentional rather than accidental.
  // Same picker as the Forward channel: no credentials, session or infra headers.
  return { ...body, $headers: pickForwardHeaders(headers) };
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
    const tag = raw.trim().slice(0, MAX_TAG_LENGTH).trimEnd();
    if (tag) out.add(tag);
  }
  return [...out];
}

function parsePriority(value: string): number | null {
  return clampPriority(Number(value));
}

function truncate(value: string, max: number): string {
  return value.length > max ? value.slice(0, max) : value;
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
  return {
    title: result.title ? truncate(result.title, TITLE_MAX) : null,
    message: truncate(result.message, MESSAGE_MAX),
    priority: result.priority,
    tags: normalizeTags(result.tags),
  };
}

export function extractFromPayload(input: ExtractInput): ExtractResult {
  const { body, headers, mode, fallback } = input;

  if (mode === "auto") {
    const auto = extractAuto(body, headers, input.source);
    // Never the payload: a formatter leaves out personal data on purpose.
    if (auto) return finalize({ ...auto, message: auto.message.trim() ? auto.message : NO_DETAILS });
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
  const title = headers.get("x-title") || null;
  const priorityHeader = headers.get("x-priority");
  const priority = priorityHeader ? clampPriority(parseInt(priorityHeader, 10)) : null;
  const tagsHeader = headers.get("x-tags");
  const tags = tagsHeader ? normalizeTags(parseTags(tagsHeader)) : [];

  return {
    title: title ? truncate(title, TITLE_MAX) : null,
    message: truncate(rawBody, MESSAGE_MAX),
    priority,
    tags,
  };
}
