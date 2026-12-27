import { describe, it, expect } from "vitest";
import { coolifySource } from "@/lib/webhook-extract/sources/coolify";

const diskUsage = {
  url: "https://coolify.example.com/server/abc123",
  event: "high_disk_usage",
  message: "High disk usage detected",
  success: false,
  threshold: 80,
  disk_usage: 81,
  server_name: "coolify-main",
  server_uuid: "abc123",
};

describe("coolifySource", () => {
  it("names the server and the usage for a disk alert", () => {
    expect(coolifySource.detect(diskUsage, {})).toBe(true);
    expect(coolifySource.extract(diskUsage, {})).toEqual({
      title: "coolify-main: High disk usage detected (81%)",
      message: "Disk usage: 81% (threshold: 80%)\nhttps://coolify.example.com/server/abc123",
      priority: 4,
      tags: ["coolify", "high_disk_usage", "coolify-main"],
    });
  });

  it("formats a failed deployment", () => {
    const body = {
      success: false,
      message: "Deployment failed",
      event: "deployment_failed",
      application_name: "shop",
      deployment_url: "https://coolify.example.com/deployment/d1",
      project: "Acme",
      environment: "production",
      pull_request_id: 12,
    };
    expect(coolifySource.extract(body, {})).toEqual({
      title: "shop: Deployment failed",
      message: "Project: Acme (production)\nPull request: #12\nhttps://coolify.example.com/deployment/d1",
      priority: 4,
      tags: ["coolify", "deployment_failed", "shop"],
    });
  });

  it("includes the error of a failed backup", () => {
    const body = {
      success: false,
      message: "Database backup failed",
      event: "backup_failed",
      database_name: "main-db",
      error_output: "pg_dump: connection refused",
      url: "https://coolify.example.com/db",
    };
    expect(coolifySource.extract(body, {})).toMatchObject({
      title: "main-db: Database backup failed",
      message: "pg_dump: connection refused\nhttps://coolify.example.com/db",
      priority: 4,
    });
  });

  it("names the server of a restarted container", () => {
    const body = {
      success: true,
      message: "Resource restarted automatically",
      event: "container_restarted",
      container_name: "web-1",
      server_name: "coolify-main",
    };
    expect(coolifySource.extract(body, {})).toMatchObject({
      title: "web-1: Resource restarted automatically",
      message: "Server: coolify-main",
      priority: null,
    });
  });

  it("lists the servers with an outdated Traefik", () => {
    const body = {
      success: false,
      message: "Traefik proxy outdated",
      event: "traefik_version_outdated",
      affected_servers_count: 1,
      servers: [{ name: "coolify-main", current_version: "3.5.0", latest_version: "3.5.6" }],
    };
    expect(coolifySource.extract(body, {})).toMatchObject({
      title: "Traefik proxy outdated",
      message: "coolify-main: 3.5.0 -> 3.5.6",
    });
  });

  it("moves a long sentence from the title to the message", () => {
    const message = "SSL certificates have been renewed for: db. These resources need to be redeployed manually.";
    const body = { success: false, message, event: "ssl_certificate_renewal", resources: ["db"], url: "https://coolify.example.com" };
    expect(coolifySource.extract(body, {})).toMatchObject({
      title: "SSL certificates renewed, redeploy needed",
      message: `${message}\nhttps://coolify.example.com`,
    });
  });

  it("does not match other payloads with the same keys", () => {
    expect(coolifySource.detect({ title: "Hi", message: "Yo" }, {})).toBe(false);
    expect(coolifySource.detect({ success: true, message: "ok", event: "user.created" }, {})).toBe(false);
    expect(coolifySource.detect({ success: true, message: "ok", event: "constructor" }, {})).toBe(false);
    expect(coolifySource.detect({ success: true, message: "ok", event: "test" }, {})).toBe(false);
    expect(
      coolifySource.detect(
        { success: true, message: "This is a test webhook notification from Coolify.", event: "test" },
        {}
      )
    ).toBe(true);
  });

  it("degrades to the plain message on malformed fields", () => {
    const body = { ...diskUsage, disk_usage: "x", threshold: null, server_name: 5, url: {} };
    expect(coolifySource.extract(body, {})).toMatchObject({
      title: "High disk usage detected",
      message: "High disk usage detected",
    });
  });
});
