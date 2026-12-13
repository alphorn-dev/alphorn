import { describe, it, expect } from "vitest";
import { pickForwardHeaders } from "@/lib/forward-headers";

describe("pickForwardHeaders", () => {
  it("keeps event headers and drops credentials, signatures and hop headers", () => {
    const result = pickForwardHeaders({
      "Content-Type": "application/json",
      "x-github-event": "push",
      "x-github-delivery": "abc123",
      "x-event-key": "repo:push",
      "user-agent": "GitHub-Hookshot/abc123",
      authorization: "Bearer secret",
      cookie: "a=b",
      "x-api-key": "secret",
      "x-hub-signature-256": "sha256=abc",
      "stripe-signature": "t=1,v1=abc",
      "x-gitlab-token": "secret",
      host: "app.example.com",
      "content-length": "42",
      "x-forwarded-for": "203.0.113.1",
      "cf-ray": "abc123",
      "x-alphorn-trace": "t",
      "api-key": "secret",
      apikey: "secret",
      "x-goog-api-key": "secret",
      "x-functions-key": "secret",
      "x-webhook-key": "secret",
      authentication: "secret",
      "x-signature-hmac-sha256": "abc",
    });
    expect(result).toEqual({
      "content-type": "application/json",
      "x-github-event": "push",
      "x-github-delivery": "abc123",
      "x-event-key": "repo:push",
      "user-agent": "GitHub-Hookshot/abc123",
    });
  });

  it("drops proxy-injected, session, identity and client-IP headers", () => {
    const dropped = [
      "x-pathname",
      "x-nonce",
      "content-security-policy",
      "x-jwt-assertion",
      "x-session-id",
      "session",
      "jenkins-crumb",
      "x-passphrase",
      "x-sig",
      "x-ms-client-principal",
      "x-ms-client-principal-id",
      "x-client-ip",
      "fly-client-ip",
      "x-envoy-external-address",
      "x-http-method-override",
      "x-original-url",
      "token",
      "x-auth-user",
      "x-api-version",
      "set-cookie",
      "proxy-authorization",
    ];
    const headers = Object.fromEntries(dropped.map((h) => [h, "v"]));
    expect(pickForwardHeaders({ ...headers, "x-gitlab-event": "Push Hook", "x-design-id": "1" })).toEqual({
      "x-gitlab-event": "Push Hook",
      "x-design-id": "1",
    });
  });
});

