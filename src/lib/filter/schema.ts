import { z } from "zod";
import { filterRegexSize, MAX_FILTER_REGEX_SIZE, MAX_REGEX_SIZE } from "./regex";

// The receiver stores priorities clamped to 1-5 and at most 20 tags of 50 characters.
const Priority = z.number().int().min(1).max(5);

// Save-time only, like all rules here: stored filters are evaluated as they are.
const PriorityCondition = z
  .object({
    field: z.literal("priority"),
    operator: z.enum(["equals", "not_equals", "greater_than", "less_than", "between"]),
    value: z.union([Priority, z.array(Priority).length(2)]),
  })
  .superRefine(({ operator, value }, ctx) => {
    let message: string | null = null;
    if (Array.isArray(value) !== (operator === "between")) {
      message = operator === "between" ? "Between requires two priorities" : "This operator requires a single priority";
    } else if (Array.isArray(value) ? value[0] > value[1] : false) {
      message = "The first priority must not be higher than the second";
    } else if (operator === "greater_than" && value === 5) {
      message = "No priority is greater than 5 (Urgent)";
    } else if (operator === "less_than" && value === 1) {
      message = "No priority is less than 1 (Min)";
    }
    if (message) ctx.addIssue({ code: "custom", message, path: ["value"] });
  });

const TagsCondition = z.object({
  field: z.literal("tags"),
  operator: z.enum(["has_any_of", "has_all_of", "has_none_of"]),
  value: z
    .array(z.string().trim().min(1, "Tags must not be empty").max(50, "Tags are at most 50 characters"))
    .min(1, "Tags condition requires at least one tag")
    .max(20, "At most 20 tags"),
});

const TitleCondition = z
  .object({
    field: z.literal("title"),
    operator: z.enum(["equals", "not_equals", "contains", "not_contains", "starts_with", "regex"]),
    value: z.string().max(1000),
  })
  .refine(({ operator, value }) => value.length <= 200 || !["equals", "contains", "starts_with"].includes(operator), {
    message: "Titles are at most 200 characters, a longer text never matches",
    path: ["value"],
  });

const MessageCondition = z.object({
  field: z.literal("message"),
  operator: z.enum(["equals", "not_equals", "contains", "not_contains", "starts_with", "regex"]),
  value: z.string().max(1000),
});

const PayloadCondition = z.object({
  field: z.literal("payload"),
  path: z.string().trim().min(1, "Payload condition requires a path").max(200),
  operator: z.enum(["equals", "not_equals", "contains", "not_contains", "starts_with", "regex"]),
  value: z.string().max(1000),
});

export const FilterCondition = z.discriminatedUnion("field", [
  PriorityCondition,
  TagsCondition,
  TitleCondition,
  MessageCondition,
  PayloadCondition,
]);

export const FilterGroup = z.object({
  // Bounded: every incoming message is evaluated against every filter.
  conditions: z.array(FilterCondition).min(1).max(20),
});

export const FilterDefinition = z
  .object({
    groups: z.array(FilterGroup).min(1).max(20),
  })
  // Reject at save time: an uncompilable pattern would otherwise silently
  // never match and drop every message for the channel. Checked for the whole
  // filter, stopping at the first problem, to bound the time spent compiling.
  .superRefine((filter, ctx) => {
    let total = 0;
    for (const [g, group] of filter.groups.entries()) {
      for (const [c, condition] of group.conditions.entries()) {
        if (condition.operator !== "regex") continue;
        const size = filterRegexSize(condition.value);
        total += size ?? 0;
        let message: string;
        if (size === null) {
          message = "Invalid regex (lookarounds and backreferences are not supported)";
        } else if (size > MAX_REGEX_SIZE) {
          message = "Regex is too complex (use smaller {n,m} repeat counts or fewer alternatives)";
        } else if (total > MAX_FILTER_REGEX_SIZE) {
          message = "The regexes in this filter are too complex together (simplify or remove some)";
        } else {
          continue;
        }
        ctx.addIssue({ code: "custom", message, path: ["groups", g, "conditions", c, "value"] });
        return;
      }
    }
  });

export type FilterCondition = z.infer<typeof FilterCondition>;
export type FilterGroup = z.infer<typeof FilterGroup>;
export type FilterDefinition = z.infer<typeof FilterDefinition>;

export const FIELD_OPERATORS = {
  priority: ["equals", "not_equals", "greater_than", "less_than", "between"],
  tags: ["has_any_of", "has_all_of", "has_none_of"],
  title: ["equals", "not_equals", "contains", "not_contains", "starts_with", "regex"],
  message: ["equals", "not_equals", "contains", "not_contains", "starts_with", "regex"],
  payload: ["equals", "not_equals", "contains", "not_contains", "starts_with", "regex"],
} as const;

export { OPERATOR_LABELS, FIELD_LABELS, PRIORITY_OPTIONS, PRIORITY_LABELS } from "./labels";

/**
 * Map our 1-5 priority scale (see PRIORITY_OPTIONS) onto a channel's own
 * scale. `scale` gives the target value for priorities 1..5 in order -
 * repeat a value to bucket adjacent priorities together (e.g. a 4-level
 * severity scale collapses Min/Low into the same bucket). Channels with a
 * 1:1 mapping (e.g. ntfy) just list five distinct values.
 */
export function mapPriorityScale<T>(
  priority: number | null | undefined,
  scale: readonly [T, T, T, T, T],
  fallback: T
): T {
  if (priority == null) return fallback;
  const index = Math.min(5, Math.max(1, Math.round(priority))) - 1;
  return scale[index];
}

export const FILTER_FIELDS = ["priority", "tags", "title", "message", "payload"] as const;
export type FilterField = (typeof FILTER_FIELDS)[number];

export interface ChannelSelection {
  channelId: string;
  filter: FilterDefinition | null;
}

/**
 * UI-facing validation: same rules the FilterDefinition Zod schema already
 * enforces, surfaced as a "Group N: ..." message for inline display next to
 * the field, instead of a bare schema-parse error.
 */
export function validateFilter(filter: FilterDefinition | null): string | null {
  if (!filter) return null;
  const result = FilterDefinition.safeParse(filter);
  if (result.success) return null;
  const issue = result.error.issues[0];
  const groupIndex = issue.path[1];
  return typeof groupIndex === "number"
    ? `Group ${groupIndex + 1}: ${issue.message}`
    : issue.message;
}
