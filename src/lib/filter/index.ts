import type { FilterDefinition, FilterCondition } from "./schema";
import { createRegexBudget, testFilterRegex, type RegexBudget } from "./regex";
import { resolvePath } from "@/lib/safe-path";

export interface FilterMessage {
  title: string | null;
  message: string;
  priority: number | null;
  tags: string[];
  payload: unknown;
}

/**
 * Evaluate a filter definition against a message.
 * Returns true if the message should be delivered (matches filter or no filter set).
 */
export function evaluateFilter(
  message: FilterMessage,
  filter: FilterDefinition | null
): boolean {
  if (!filter) return true;
  const budget = createRegexBudget();
  // OR: any group match → deliver
  return filter.groups.some((group) =>
    // AND: all conditions in group must match
    group.conditions.every((condition) => evaluateCondition(message, condition, budget))
  );
}

/**
 * Evaluate a single condition against a message.
 * Returns true if the condition matches.
 */
export function evaluateCondition(
  message: FilterMessage,
  condition: FilterCondition,
  budget: RegexBudget = createRegexBudget()
): boolean {
  switch (condition.field) {
    case "priority":
      return evaluatePriority(message.priority, condition.operator, condition.value);
    case "tags":
      return evaluateTags(message.tags, condition.operator, condition.value);
    case "title":
      return evaluateString(message.title ?? "", condition.operator, condition.value, budget);
    case "message":
      return evaluateString(message.message, condition.operator, condition.value, budget);
    case "payload":
      return evaluatePayload(message.payload, condition.path, condition.operator, condition.value, budget);
  }
}

function evaluatePriority(
  priority: number | null,
  operator: string,
  value: number | number[]
): boolean {
  // A missing priority is "not equal" to anything, and fails every other test.
  if (priority === null) return operator === "not_equals";
  switch (operator) {
    case "equals":
      return priority === value;
    case "not_equals":
      return priority !== value;
    case "greater_than":
      return priority > (value as number);
    case "less_than":
      return priority < (value as number);
    case "between": {
      // Filters stored before the schema tied the value to the operator can hold a single number.
      if (!Array.isArray(value)) return false;
      const [min, max] = value;
      return priority >= min && priority <= max;
    }
    default:
      return false;
  }
}

function evaluateTags(
  tags: string[],
  operator: string,
  value: string[]
): boolean {
  const lowerTags = tags.map((t) => t.toLowerCase());
  const lowerValue = value.map((v) => v.toLowerCase());
  switch (operator) {
    case "has_any_of":
      return lowerValue.some((v) => lowerTags.includes(v));
    case "has_all_of":
      return lowerValue.every((v) => lowerTags.includes(v));
    case "has_none_of":
      return !lowerValue.some((v) => lowerTags.includes(v));
    default:
      return false;
  }
}

function evaluateString(
  text: string,
  operator: string,
  value: string,
  budget: RegexBudget
): boolean {
  if (operator === "regex") return testFilterRegex(value, text, budget);
  const lower = text.toLowerCase();
  const lowerValue = value.toLowerCase();
  switch (operator) {
    case "equals":
      return lower === lowerValue;
    case "not_equals":
      return lower !== lowerValue;
    case "contains":
      return lower.includes(lowerValue);
    case "not_contains":
      return !lower.includes(lowerValue);
    case "starts_with":
      return lower.startsWith(lowerValue);
    default:
      return false;
  }
}

/**
 * String() for JSON values, except that it cannot throw: String() calls an
 * object's own "toString" key, which a payload can set to anything.
 */
function jsonToString(value: unknown): string {
  if (Array.isArray(value)) return value.map((v) => (v === null ? "" : jsonToString(v))).join(",");
  if (value !== null && typeof value === "object") return "[object Object]";
  return String(value);
}

function evaluatePayload(
  payload: unknown,
  path: string,
  operator: string,
  value: string,
  budget: RegexBudget
): boolean {
  // A missing path reads as "", the same way a missing title does, so the
  // negations (not_equals, not_contains) match and the rest do not.
  const resolved = resolvePath(payload, path);
  return evaluateString(resolved === undefined ? "" : jsonToString(resolved), operator, value, budget);
}
