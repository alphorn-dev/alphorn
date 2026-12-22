import { describe, expect, it } from "vitest";
import { buildExamples } from "@/app/(dashboard)/webhooks/[id]/webhook-examples";

describe("cURL examples", () => {
  const curl = (requireAuth: boolean) =>
    buildExamples("https://example.com/n/x", "KEY", requireAuth).find((e) => e.value === "curl")!;

  it.each([true, false])("continue every line but the last with one backslash (API key: %s)", (requireAuth) => {
    const lines = curl(requireAuth).minimal.split("\n");
    expect(lines).toHaveLength(requireAuth ? 3 : 2);
    for (const line of lines.slice(0, -1)) expect(line).toMatch(/[^\\ ] \\$/);
    expect(lines.at(-1)).not.toMatch(/\\$/);
  });
});
