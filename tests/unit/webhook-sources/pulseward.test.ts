import { describe, it, expect } from "vitest";
import { pulsewardSource } from "@/lib/webhook-extract/sources/pulseward";
import { extractFromPayload } from "@/lib/webhook-extract";

// Bodies exactly as Pulseward sends them (its core/notify/testdata/alphorn.json and webhook.json).
const alphornBody = {
  "title": "New issue WEB-42: TypeError: a < b & c",
  "message": "app.js in run\nLevel: error\nEnvironment: production\nEvents: 3\nhttps://pw.example/acme/errors/issues/WEB-42",
  "priority": 4,
  "tags": [
    "pulseward",
    "source:errors",
    "event:issue.new_issue",
    "severity:error",
    "project:web"
  ],
  "source": "pulseward",
  "module": "errors",
  "id": "0195f000-0000-7000-8000-00000000d001",
  "event": "issue.new_issue",
  "severity": "error",
  "url": "https://pw.example/acme/errors/issues/WEB-42",
  "fields": [
    {
      "name": "Level",
      "value": "error"
    },
    {
      "name": "Environment",
      "value": "production"
    },
    {
      "name": "Events",
      "value": "3"
    }
  ],
  "project": {
    "slug": "web",
    "name": "Web"
  },
  "org": {
    "slug": "acme",
    "name": "Acme"
  },
  "data": {
    "issue": {
      "number": 42,
      "shortId": "WEB-42"
    }
  },
  "timestamp": "2026-11-22T11:00:00Z"
};
const webhookBody = {
  "id": "0195f000-0000-7000-8000-00000000d001",
  "event": "issue.new_issue",
  "severity": "error",
  "title": "New issue WEB-42: TypeError: a < b & c",
  "body": "app.js in run",
  "url": "https://pw.example/acme/errors/issues/WEB-42",
  "fields": [
    {
      "name": "Level",
      "value": "error"
    },
    {
      "name": "Environment",
      "value": "production"
    },
    {
      "name": "Events",
      "value": "3"
    }
  ],
  "project": {
    "slug": "web",
    "name": "Web"
  },
  "org": {
    "slug": "acme",
    "name": "Acme"
  },
  "source": "errors",
  "data": {
    "issue": {
      "number": 42,
      "shortId": "WEB-42"
    }
  },
  "timestamp": "2026-11-22T11:00:00Z",
  "text": "🔴 [Web] New issue WEB-42: TypeError: a < b & c\napp.js in run\nLevel: error\nEnvironment: production\nEvents: 3\nhttps://pw.example/acme/errors/issues/WEB-42"
};
const headers = { "x-pulseward-event": "issue.new_issue", "x-pulseward-delivery": alphornBody.id };
const templates = { titleTemplate: null, messageTemplate: null, tagsTemplate: null, priorityTemplate: null };

const expected = {
  title: "New issue WEB-42: TypeError: a < b & c",
  message: "app.js in run\nLevel: error\nEnvironment: production\nEvents: 3\nhttps://pw.example/acme/errors/issues/WEB-42",
  priority: 4,
  tags: ["pulseward", "source:errors", "event:issue.new_issue", "severity:error", "project:web"],
};

describe("pulsewardSource", () => {
  it("takes the native fields of the Alphorn channel as they are", () => {
    expect(pulsewardSource.detect(alphornBody, headers)).toBe(true);
    expect(pulsewardSource.extract(alphornBody, headers)).toEqual(expected);
  });

  it("maps the Generic webhook body to the same message", () => {
    expect(pulsewardSource.detect(webhookBody, headers)).toBe(true);
    expect(pulsewardSource.extract(webhookBody, headers)).toEqual(expected);
  });

  it("recognizes the Alphorn body without the header", () => {
    expect(pulsewardSource.detect(alphornBody, {})).toBe(true);
    expect(pulsewardSource.detect({ source: "errors", event: "x" }, {})).toBe(false);
  });

  it("maps severities to priorities", () => {
    for (const [severity, priority] of [["critical", 5], ["error", 4], ["warning", 3], ["info", 2], ["resolved", 2], ["bogus", null]] as const) {
      expect(pulsewardSource.extract({ ...webhookBody, severity }, headers).priority).toBe(priority);
    }
  });

  it("is what auto extraction produces, and the native fields also work without auto mode", () => {
    expect(extractFromPayload({ body: alphornBody, headers, mode: "auto", templates })).toEqual(expected);
    // extract mode "none" (generic heuristic): title, message, priority and tags still come through.
    expect(extractFromPayload({ body: alphornBody, headers: {}, mode: "none", templates })).toEqual(expected);
  });
});

describe("huge arrays", () => {
  it("does not overflow the call stack", () => {
    const tags = Array.from({ length: 200_000 }, () => "web");
    expect(pulsewardSource.extract({ title: "t", message: "m", tags }, {}).tags).toEqual(["web"]);
  });
});
