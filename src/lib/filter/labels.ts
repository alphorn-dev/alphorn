// Dependency-free so client components can import these without pulling in
// zod and re2js through ./schema.

export const OPERATOR_LABELS: Record<string, string> = {
  equals: "equals",
  not_equals: "does not equal",
  greater_than: "greater than",
  less_than: "less than",
  between: "between",
  contains: "contains",
  not_contains: "does not contain",
  starts_with: "starts with",
  regex: "matches regex",
  has_any_of: "has any of",
  has_all_of: "has all of",
  has_none_of: "has none of",
};

export const FIELD_LABELS: Record<string, string> = {
  priority: "Priority",
  tags: "Tags",
  title: "Title",
  message: "Message",
  payload: "Payload",
};

export const PRIORITY_OPTIONS = [
  { value: 1, label: "Min" },
  { value: 2, label: "Low" },
  { value: 3, label: "Default" },
  { value: 4, label: "High" },
  { value: 5, label: "Urgent" },
] as const;

export const PRIORITY_LABELS: Record<number, string> = Object.fromEntries(
  PRIORITY_OPTIONS.map((p) => [p.value, p.label])
);
