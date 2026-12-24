/**
 * Truncates text to at most `max` chars, replacing the cut tail with an
 * ellipsis so the result stays within the limit. Use per-channel API limits
 * (Slack block text, Discord embeds, SMS bodies, …) as `max`.
 */
export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  // Without the first half of an emoji that the cut split in two.
  return text.slice(0, Math.max(0, max - 1)).replace(/[\uD800-\uDBFF]$/, "") + "…";
}

/** truncate() for text with HTML entities: drops one the cut split in half ("&am"). */
export function truncateEscaped(text: string, max: number): string {
  return text.length <= max ? text : truncate(text, max).replace(/&[a-z]*…$/, "…");
}
