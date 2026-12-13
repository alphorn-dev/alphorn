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
});

