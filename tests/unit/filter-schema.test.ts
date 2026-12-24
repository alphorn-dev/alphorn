import { describe, it, expect } from "vitest";
import {
  validateFilter,
  FilterDefinition,
  FIELD_OPERATORS,
  OPERATOR_LABELS,
  FIELD_LABELS,
  PRIORITY_OPTIONS,
  PRIORITY_LABELS,
  FILTER_FIELDS,
} from "@/lib/filter/schema";

describe("validateFilter", () => {
  it("returns null for null filter", () => {
    expect(validateFilter(null)).toBeNull();
  });

  it("returns null for valid filter", () => {
    const filter: FilterDefinition = {
      groups: [
        {
          conditions: [{ field: "priority", operator: "equals", value: 3 }],
        },
      ],
    };
    expect(validateFilter(filter)).toBeNull();
  });

  it("returns error for empty tags value", () => {
    const filter: FilterDefinition = {
      groups: [
        {
          conditions: [{ field: "tags", operator: "has_any_of", value: [] }],
        },
      ],
    };
    expect(validateFilter(filter)).toMatch(/Tags condition requires at least one tag/);
  });

  it("returns error for empty payload path", () => {
    const filter: FilterDefinition = {
      groups: [
        {
          conditions: [
            { field: "payload", path: "  ", operator: "equals", value: "test" },
          ],
        },
      ],
    };
    expect(validateFilter(filter)).toMatch(/Payload condition requires a path/);
  });

  it("includes group number in error message", () => {
    const filter: FilterDefinition = {
      groups: [
        { conditions: [{ field: "priority", operator: "equals", value: 1 }] },
        {
          conditions: [{ field: "tags", operator: "has_any_of", value: [] }],
        },
      ],
    };
    expect(validateFilter(filter)).toMatch(/Group 2/);
  });

  it("returns the first validation error it encounters", () => {
    const filter: FilterDefinition = {
      groups: [
        {
          conditions: [
            { field: "tags", operator: "has_any_of", value: [] },
            { field: "payload", path: "", operator: "equals", value: "test" },
          ],
        },
      ],
    };
    expect(validateFilter(filter)).toBe(
      "Group 1: Tags condition requires at least one tag"
    );
  });
});

describe("filter schema metadata", () => {
  it("exposes the expected operators for each field", () => {
    expect(FIELD_OPERATORS.priority).toContain("between");
    expect(FIELD_OPERATORS.tags).toEqual(["has_any_of", "has_all_of", "has_none_of"]);
    expect(FIELD_OPERATORS.payload).toContain("regex");
  });

  it("defines human-readable labels for fields and operators", () => {
    expect(OPERATOR_LABELS.not_contains).toBe("does not contain");
    expect(FIELD_LABELS.payload).toBe("Payload");
  });

  it("keeps priority options and labels in sync", () => {
    expect(PRIORITY_OPTIONS).toHaveLength(5);
    expect(PRIORITY_LABELS[1]).toBe("Min");
    expect(PRIORITY_LABELS[5]).toBe("Urgent");
  });

  it("lists all supported filter fields", () => {
    expect(FILTER_FIELDS).toEqual(["priority", "tags", "title", "message", "payload"]);
  });
});

describe("FilterDefinition regex validation", () => {
  const withRegex = (value: string) => ({
    groups: [{ conditions: [{ field: "title", operator: "regex", value }] }],
  });

  it("accepts a valid regex", () => {
    expect(FilterDefinition.safeParse(withRegex("^deploy (ok|failed)$")).success).toBe(true);
  });

  it("rejects an uncompilable regex", () => {
    expect(FilterDefinition.safeParse(withRegex("[invalid")).success).toBe(false);
  });

  it("rejects lookarounds, which RE2 does not support", () => {
    expect(FilterDefinition.safeParse(withRegex("foo(?=bar)")).success).toBe(false);
  });
});

describe("FilterDefinition regex complexity", () => {
  const withRegexes = (...values: string[]) => ({
    groups: values.map((value) => ({ conditions: [{ field: "title" as const, operator: "regex" as const, value }] })),
  });

  it.each([
    "[ab]{0,1000}[ac]{0,1000}[ad]{0,1000}[ae]{0,1000}z",
    "\\pL{0,1000}".repeat(90),
    `(${"ab".repeat(400)}){1000}`,
    `\\Q[\\E(${"ab".repeat(400)}){1000}]`,
    `[[:alpha:](](${"ab".repeat(400)}){1000}`,
  ])("rejects a pattern that expands too far, quickly and by name (%#)", (pattern) => {
    const start = performance.now();
    expect(validateFilter(withRegexes("ok", pattern))).toMatch(/^Group 2: Regex is too complex/);
    // Expanding these takes from 100 ms to seconds; they must be refused before that.
    expect(performance.now() - start).toBeLessThan(100);
  });

  it("still names an invalid regex as invalid", () => {
    expect(validateFilter(withRegexes("[invalid"))).toMatch(/^Group 1: Invalid regex/);
  });

  it("rejects a filter whose regexes are too complex together", () => {
    const pattern = "[0-9a-f]{150}";
    expect(validateFilter(withRegexes(...Array(6).fill(pattern)))).toBeNull();
    expect(validateFilter(withRegexes(...Array(7).fill(pattern)))).toMatch(/^Group 7: .*too complex/);
  });

  it.each([
    "^(critical|error|fatal|warning)\\b.*(disk|cpu|memory) usage",
    "[a-z0-9._%+-]+@[a-z0-9.-]+\\.[a-z]{2,}",
    "\\b\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}\\b",
    "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}",
    "\\b[0-9a-f]{64}\\b",
    "error.{0,100}timeout",
    "^(prod|staging|dev)-(web|api|db|worker|cache)-[0-9]{1,4}\\.(eu|us|ap)-(north|south|east|west|central)-[1-3]\\.example\\.com$",
  ])("accepts an ordinary pattern: %s", (pattern) => {
    expect(validateFilter(withRegexes(pattern))).toBeNull();
  });
});

describe("FilterDefinition bounds", () => {
  const parse = (condition: unknown) =>
    FilterDefinition.safeParse({ groups: [{ conditions: [condition] }] }).success;

  it("accepts priorities 1-5 and rejects values outside the receiver's range", () => {
    expect(parse({ field: "priority", operator: "equals", value: 1 })).toBe(true);
    expect(parse({ field: "priority", operator: "between", value: [2, 5] })).toBe(true);
    expect(parse({ field: "priority", operator: "equals", value: 0 })).toBe(false);
    expect(parse({ field: "priority", operator: "less_than", value: 6 })).toBe(false);
    expect(parse({ field: "priority", operator: "equals", value: 2.5 })).toBe(false);
    expect(parse({ field: "priority", operator: "between", value: [1, 1e9] })).toBe(false);
  });

  it("bounds tags to 20 tags of 50 characters", () => {
    const tags = (n: number, len = 5) => Array.from({ length: n }, (_, i) => `${i}`.padEnd(len, "x"));
    expect(parse({ field: "tags", operator: "has_any_of", value: tags(20, 50) })).toBe(true);
    expect(parse({ field: "tags", operator: "has_any_of", value: tags(21) })).toBe(false);
    expect(parse({ field: "tags", operator: "has_any_of", value: ["x".repeat(51)] })).toBe(false);
  });

  it("bounds the payload path", () => {
    const condition = { field: "payload", operator: "equals", value: "v" };
    expect(parse({ ...condition, path: "data.type" })).toBe(true);
    expect(parse({ ...condition, path: "a".repeat(201) })).toBe(false);
  });

  it("ties the priority value to the operator and rejects conditions that never match", () => {
    const priority = (operator: string, value: unknown) =>
      validateFilter({ groups: [{ conditions: [{ field: "priority", operator, value }] }] } as FilterDefinition);
    expect(priority("between", 3)).toMatch(/^Group 1: Between requires two/);
    expect(priority("equals", [1, 3])).toMatch(/single priority/);
    expect(priority("between", [4, 2])).toMatch(/must not be higher/);
    expect(priority("greater_than", 5)).toMatch(/greater than 5/);
    expect(priority("less_than", 1)).toMatch(/less than 1/);
    for (const [operator, value] of [["between", [3, 3]], ["greater_than", 4], ["less_than", 2], ["not_equals", 5]] as const) {
      expect(priority(operator, value)).toBeNull();
    }
  });

  it("trims tags and rejects blank ones and texts longer than a title", () => {
    const tags = FilterDefinition.parse({ groups: [{ conditions: [{ field: "tags", operator: "has_any_of", value: [" ops "] }] }] });
    expect(tags.groups[0].conditions[0].value).toEqual(["ops"]);
    expect(parse({ field: "tags", operator: "has_any_of", value: [" "] })).toBe(false);
    expect(parse({ field: "title", operator: "contains", value: "x".repeat(201) })).toBe(false);
    expect(parse({ field: "title", operator: "not_contains", value: "x".repeat(201) })).toBe(true);
    expect(parse({ field: "message", operator: "contains", value: "x".repeat(201) })).toBe(true);
  });
});
