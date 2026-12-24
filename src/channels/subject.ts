import { truncate } from "./truncate";

const SUBJECT_MAX = 100;

/**
 * Derive a subject line for protocols that require one (email, alerting).
 * Falls back to the first non-empty line of the message, truncated.
 */
export function subjectFallback(
  title: string | null,
  message: string
): string {
  if (title) return title;
  const firstLine = message.split("\n").map((l) => l.trim()).find(Boolean) ?? "";
  if (!firstLine) return "Notification";
  return truncate(firstLine, SUBJECT_MAX);
}
