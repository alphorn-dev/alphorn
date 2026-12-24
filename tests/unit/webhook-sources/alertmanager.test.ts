import { describe, it, expect } from "vitest";
import { alertmanagerSource, grafanaSource } from "@/lib/webhook-extract/sources/alertmanager";

const alert = (severity: string, status = "firing") => ({ status, labels: { alertname: "Disk", severity } });
const group = (alerts: unknown[], status = "firing") => ({ status, groupKey: "k", commonLabels: { alertname: "Disk" }, alerts });

describe("alertmanager groups with mixed severities", () => {
  it.each([alertmanagerSource, grafanaSource])("uses the highest severity that is firing: $id", (source) => {
    const mixed = source.extract(group([alert("warning"), alert("critical"), alert("info")]), {});
    expect(mixed.priority).toBe(5);
    expect(mixed.tags).toContain("critical");
    expect(source.extract(group([alert("warning"), alert("critical", "resolved")]), {}).priority).toBe(4);
    expect(source.extract(group([alert("info"), { status: "firing", labels: {} }]), {}).priority).toBe(4);
  });

  it("keeps a resolved group at priority 2", () => {
    expect(alertmanagerSource.extract(group([alert("critical", "resolved")], "resolved"), {}).priority).toBe(2);
  });
});
