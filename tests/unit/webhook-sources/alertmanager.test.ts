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

  it("names the affected instance and counts only firing alerts", () => {
    const disk = (instance: string, status: string, summary = "Disk almost full") => ({
      status,
      labels: { alertname: "Disk", severity: "critical", instance },
      annotations: { summary },
    });
    const body = group([disk("web-2:9100", "resolved"), disk("web-1:9100", "firing"), disk("db-1", "firing", "Disk full on db-1")]);
    expect(alertmanagerSource.extract(body, {})).toMatchObject({
      title: "[FIRING:2] Disk",
      message: "- Disk almost full (web-1:9100)\n- Disk full on db-1\n- Resolved: Disk almost full (web-2:9100)",
    });
  });

  it("names namespace and pod", () => {
    const labels = { alertname: "CrashLoop", namespace: "shop", pod: "api-0" };
    expect(alertmanagerSource.extract(group([{ status: "firing", labels }]), {}).message).toBe("- CrashLoop (shop, api-0)");
  });
});
