import { describe, it, expect } from "vitest";
import { extractFromPayload, extractFromText } from "@/lib/webhook-extract";

describe("extractFromPayload", () => {
  it("uses the template when set", () => {
    const result = extractFromPayload({
      mode: "template",
      body: { action: "opened", issue: { title: "Bug", body: "details" } },
      headers: {},
      templates: {
        titleTemplate: "{action}: {issue.title}",
        messageTemplate: "{issue.body}",
        tagsTemplate: null,
        priorityTemplate: null,
      },
    });
    expect(result.title).toBe("opened: Bug");
    expect(result.message).toBe("details");
  });

  it("falls back to heuristic when template is null", () => {
    const result = extractFromPayload({
      mode: "template",
      body: { title: "Hi", message: "Hello" },
      headers: {},
      templates: {
        titleTemplate: null,
        messageTemplate: null,
        tagsTemplate: null,
        priorityTemplate: null,
      },
    });
    expect(result.title).toBe("Hi");
    expect(result.message).toBe("Hello");
  });

  it("falls back to heuristic when template resolves to empty", () => {
    const result = extractFromPayload({
      mode: "template",
      body: { title: "Heuristic title", message: "Heuristic message" },
      headers: {},
      templates: {
        titleTemplate: "{missing.path}",
        messageTemplate: "{also.missing}",
        tagsTemplate: null,
        priorityTemplate: null,
      },
    });
    expect(result.title).toBe("Heuristic title");
    expect(result.message).toBe("Heuristic message");
  });

  it("falls back to stringified JSON when message is still empty", () => {
    const result = extractFromPayload({
      mode: "template",
      body: { unrelated: { stuff: 42 } },
      headers: {},
      templates: {
        titleTemplate: null,
        messageTemplate: null,
        tagsTemplate: null,
        priorityTemplate: null,
      },
    });
    expect(result.title).toBeNull();
    expect(result.message).toContain("unrelated");
    expect(result.message).toContain("42");
  });

  it("truncates the JSON fallback to 4000 chars", () => {
    const huge: Record<string, string> = {};
    for (let i = 0; i < 500; i++) huge[`k${i}`] = "v".repeat(20);
    const result = extractFromPayload({
      mode: "template",
      body: huge,
      headers: {},
      templates: {
        titleTemplate: null,
        messageTemplate: null,
        tagsTemplate: null,
        priorityTemplate: null,
      },
    });
    expect(result.message.length).toBe(4000);
  });

  it("supports header access for alphanumeric names via $headers", () => {
    const result = extractFromPayload({
      mode: "template",
      body: { issue: { title: "Bug" } },
      headers: { xevent: "issues" },
      templates: {
        titleTemplate: "{$headers.xevent}: {issue.title}",
        messageTemplate: null,
        tagsTemplate: null,
        priorityTemplate: null,
      },
    });
    expect(result.title).toBe("issues: Bug");
  });

  it("strips sensitive headers before exposing to templates", () => {
    const result = extractFromPayload({
      mode: "template",
      body: { issue: { title: "Bug" } },
      headers: {
        authorization: "Bearer secret",
        cookie: "session=xyz",
        "x-api-key": "key123",
        "x-auth-token": "tok",
      },
      templates: {
        titleTemplate:
          "[{$headers.authorization}][{$headers.cookie}][{$headers.x_api_key}][{$headers.x_auth_token}]",
        messageTemplate: "fallback",
        tagsTemplate: null,
        priorityTemplate: null,
      },
    });
    expect(result.title).toBe("[][][][]");
  });

  it("truncates very long templated titles to 200 chars", () => {
    const long = "x".repeat(500);
    const result = extractFromPayload({
      mode: "template",
      body: { title: long },
      headers: {},
      templates: {
        titleTemplate: null,
        messageTemplate: "msg",
        tagsTemplate: null,
        priorityTemplate: null,
      },
    });
    expect(result.title?.length).toBe(200);
  });

  it("truncates very long templated messages to 4000 chars", () => {
    const long = "y".repeat(5000);
    const result = extractFromPayload({
      mode: "template",
      body: { message: long },
      headers: {},
      templates: {
        titleTemplate: null,
        messageTemplate: null,
        tagsTemplate: null,
        priorityTemplate: null,
      },
    });
    expect(result.message.length).toBe(4000);
  });

  it("parses tags from a template that resolves to comma string", () => {
    const result = extractFromPayload({
      mode: "template",
      body: { repo: "alphorn", env: "prod" },
      headers: {},
      templates: {
        titleTemplate: null,
        messageTemplate: "{repo}",
        tagsTemplate: "{repo},{env}",
        priorityTemplate: null,
      },
    });
    expect(result.tags).toEqual(["alphorn", "prod"]);
  });

  it("parses priority from a template that resolves to a number string", () => {
    const result = extractFromPayload({
      mode: "template",
      body: { level: 3 },
      headers: {},
      templates: {
        titleTemplate: null,
        messageTemplate: "{level}",
        tagsTemplate: null,
        priorityTemplate: "{level}",
      },
    });
    expect(result.priority).toBe(3);
  });

  it("falls back to heuristic priority/tags when templates resolve empty", () => {
    const result = extractFromPayload({
      mode: "template",
      body: { message: "hi", priority: 9, tags: ["alert"] },
      headers: {},
      templates: {
        titleTemplate: null,
        messageTemplate: null,
        tagsTemplate: "{missing}",
        priorityTemplate: "{missing}",
      },
    });
    expect(result.priority).toBe(5);
    expect(result.tags).toEqual(["alert"]);
  });

  it("clamps a template priority that resolves out of range", () => {
    const result = extractFromPayload({
      mode: "template",
      body: { level: 2147483648 },
      headers: {},
      templates: {
        titleTemplate: null,
        messageTemplate: "msg",
        tagsTemplate: null,
        priorityTemplate: "{level}",
      },
    });
    expect(result.priority).toBe(5);
  });
});

describe("extractFromText", () => {
  it("passes through an in-range X-Priority header", () => {
    const result = extractFromText(
      "body",
      new Headers({ "x-title": "T", "x-priority": "4", "x-tags": "a,b" })
    );
    expect(result.title).toBe("T");
    expect(result.message).toBe("body");
    expect(result.priority).toBe(4);
    expect(result.tags).toEqual(["a", "b"]);
  });

  it("clamps an out-of-range X-Priority header", () => {
    const result = extractFromText("body", new Headers({ "x-priority": "2147483648" }));
    expect(result.priority).toBe(5);
  });

  it("returns null priority for a non-numeric X-Priority header", () => {
    const result = extractFromText("body", new Headers({ "x-priority": "urgent" }));
    expect(result.priority).toBeNull();
  });

  it("normalizes X-Tags: trimmed, unique, at most 20 of 50 characters", () => {
    const header = [" a ", "a", "", "b".repeat(80), ...Array.from({ length: 40 }, (_, i) => `t${i}`)].join(",");
    const result = extractFromText("body", new Headers({ "x-tags": header }));
    expect(result.tags).toHaveLength(20);
    expect(result.tags[0]).toBe("a");
    expect(result.tags[1]).toBe("b".repeat(50));
    expect(new Set(result.tags).size).toBe(20);
  });
});

describe("tag and template limits", () => {
  const templates = {
    titleTemplate: null,
    messageTemplate: null,
    tagsTemplate: null,
    priorityTemplate: null,
  };

  it("caps payload tags to 20 unique tags of 50 characters", () => {
    const tags = [" x ", "x", ...Array.from({ length: 150_000 }, (_, i) => `tag-${i}`), "y".repeat(99)];
    const result = extractFromPayload({ body: { message: "m", tags }, headers: {}, mode: "none", templates });
    expect(result.tags).toHaveLength(20);
    expect(result.tags[0]).toBe("x");
  });

  it("stays bounded for a tags template that repeats a 1 MB value", () => {
    const body = { a: "x,".repeat(500_000) };
    const started = Date.now();
    const result = extractFromPayload({
      body,
      headers: {},
      mode: "template",
      templates: { ...templates, tagsTemplate: "{a}".repeat(166), titleTemplate: "{a}{a}", messageTemplate: "{a}".repeat(166) },
    });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(result.tags).toEqual(["x"]);
    expect(result.title).toHaveLength(200);
    expect(result.message).toHaveLength(4000);
  });

  it("caps template tags with more than 20 entries", () => {
    const body = { t: Array.from({ length: 30 }, (_, i) => `t${i}`).join(",") };
    const result = extractFromPayload({ body, headers: {}, mode: "template", templates: { ...templates, tagsTemplate: "{t}" } });
    expect(result.tags).toHaveLength(20);
  });

  it("does not expose credential or proxy headers to templates", () => {
    const result = extractFromPayload({
      body: {},
      headers: { token: "secret", session: "s", "x-pathname": "/n/pub", "content-type": "text/plain" },
      mode: "template",
      templates: { ...templates, messageTemplate: "[{$headers.token}{$headers.session}]" },
    });
    expect(result.message).toBe("[]");
  });
});

describe("cutting text with emoji", () => {
  const templates = { titleTemplate: null, messageTemplate: null, tagsTemplate: null, priorityTemplate: null };

  it("drops an emoji that only half fits instead of leaving a lone surrogate", () => {
    const body = {
      title: `${"t".repeat(199)}\u{1F680}`,
      message: `${"m".repeat(3999)}\u{1F680}`,
      tags: [`${"g".repeat(49)}\u{1F680}`],
    };
    const result = extractFromPayload({ body, headers: {}, mode: "none", templates });
    expect(result).toMatchObject({ title: "t".repeat(199), message: "m".repeat(3999), tags: ["g".repeat(49)] });
    expect(extractFromText(body.message, new Headers()).message).toBe("m".repeat(3999));
  });
});

describe("X-Title and X-Tags with non-ASCII text", () => {
  // What Node hands over for UTF-8 header bytes: one character per byte.
  const wire = (text: string) => Buffer.from(text, "utf8").toString("latin1");

  it("decodes UTF-8", () => {
    const result = extractFromText("body", new Headers({ "x-title": wire("Prüfung \u{1F680} ok"), "x-tags": wire("größe,ops") }));
    expect(result).toMatchObject({ title: "Prüfung \u{1F680} ok", tags: ["größe", "ops"] });
  });

  it("keeps a latin1 value", () => {
    expect(extractFromText("body", new Headers({ "x-title": "Prüfung" })).title).toBe("Prüfung");
  });
});

describe("blank messages", () => {
  it("get a text channels accept", () => {
    expect(extractFromText("", new Headers({ "x-title": "Backup" }))).toMatchObject({ title: "Backup", message: "No further details." });
    expect(extractFromText(" \n", new Headers())).toMatchObject({ title: null, message: "Empty message received." });
    expect(extractFromText(`${" ".repeat(4000)}late`, new Headers()).message).toBe("Empty message received.");
  });
});
