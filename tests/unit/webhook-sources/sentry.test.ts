import { describe, it, expect } from "vitest";
import { sentrySource } from "@/lib/webhook-extract/sources/sentry";

const extract = (resource: string, body: Record<string, unknown>) =>
  sentrySource.extract(body, { "sentry-hook-resource": resource });
const actor = { type: "user", id: 1, name: "colleen" };

describe("sentrySource", () => {
  it("marks a resolved issue as recovered (priority 2), whatever its level", () => {
    const data = { issue: { title: "TypeError", level: "fatal" } };
    expect(extract("issue", { action: "resolved", data }).priority).toBe(2);
    expect(extract("issue", { action: "created", data }).priority).toBe(5);
  });

  // https://docs.sentry.io/organization/integrations/integration-platform/webhooks/comments/
  it("shows the comment", () => {
    const data = { comment: "adding a comment", project_slug: "web", comment_id: 1234, issue_id: 100 };
    expect(extract("comment", { action: "created", data, actor })).toEqual({
      title: "Comment created in web",
      message: "By colleen\nadding a comment",
      priority: null,
      tags: ["sentry", "comment"],
    });
  });

  // https://docs.sentry.io/organization/integrations/integration-platform/webhooks/installation/
  it("describes an installation without its grant code", () => {
    const installation = { status: "pending", organization: { slug: "test-org" }, app: { slug: "hooks" }, code: "grant123" };
    const result = extract("installation", { action: "created", data: { installation }, actor });
    expect(result).toMatchObject({ title: "Integration installed: hooks", message: "Organization: test-org\nBy colleen" });
    expect(JSON.stringify(result)).not.toContain("grant123");
  });

  it("names the project of an issue and of an issue alert", () => {
    const issue = { title: "TypeError", level: "error", project: { id: "1", name: "Shop Web", slug: "shop-web" } };
    expect(extract("issue", { action: "created", data: { issue } }).title).toBe("[shop-web] Issue created: TypeError");
    const event = { title: "TypeError", project: 1, url: "https://sentry.io/api/0/projects/test-org/front-end/events/e48/" };
    expect(extract("event_alert", { action: "triggered", data: { event, triggered_rule: "Prod" } }).title).toBe(
      "[front-end] Prod: TypeError"
    );
  });
});
