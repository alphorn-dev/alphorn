/**
 * Minimal `{dotted.path}` template resolver used by webhook extraction.
 * Intentionally has no conditionals, loops, or helpers - users cannot
 * write logic into templates. Missing paths render as empty string.
 */

import { resolvePath } from "@/lib/safe-path";
import { cut } from "./sources/util";

const PLACEHOLDER = /\{(\$?[a-zA-Z0-9_.-]+)\}/g;

/** Output cap: the message limit, the largest field a template feeds. */
export const TEMPLATE_OUTPUT_MAX = 4000;

function render(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

/**
 * The template text is short, but one placeholder can repeat a 1 MB payload
 * value, so the output is capped at `maxLength` while expanding: each value is
 * cut to the room left, and expansion stops once the cap is reached.
 */
export function resolveTemplate(
  template: string,
  context: Record<string, unknown>,
  maxLength: number = TEMPLATE_OUTPUT_MAX
): string {
  let out = "";
  let last = 0;
  for (const match of template.matchAll(PLACEHOLDER)) {
    out += template.slice(last, match.index);
    last = match.index + match[0].length;
    if (out.length >= maxLength) break;
    out += render(resolvePath(context, match[1])).slice(0, maxLength - out.length);
  }
  out += template.slice(last);
  return cut(out, maxLength);
}
