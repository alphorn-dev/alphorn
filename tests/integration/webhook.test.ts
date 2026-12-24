import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { hashApiKey } from "@/lib/api-key";

const mocks = vi.hoisted(() => ({
  getCachedWebhook: vi.fn(),
  persistMessage: vi.fn(),
  evaluateFilter: vi.fn(() => true),
  loggerChild: vi.fn(),
  checkQuota: vi.fn<
    (...args: unknown[]) => Promise<
      | { allowed: true; limit?: number; usage?: number; plan?: string }
      | { allowed: false; limit: number; usage: number; plan: string }
    >
  >(async () => ({ allowed: true })),
  countMessages: vi.fn<(...args: unknown[]) => Promise<number>>(async () => 0),
  isBillingEnabled: vi.fn(() => false),
}));

vi.mock("@/lib/webhook-cache", () => ({
  getCachedWebhook: mocks.getCachedWebhook,
}));

vi.mock("@/lib/delivery", () => ({
  persistMessageAndEnqueueDeliveries: mocks.persistMessage,
}));

vi.mock("@/lib/filter", () => ({
  evaluateFilter: mocks.evaluateFilter,
}));

vi.mock("@/lib/billing/subscription", () => ({
  checkMessageQuotaForSubscription: mocks.checkQuota,
  countMessagesInPeriod: mocks.countMessages,
  limitsForSubscription: () => ({
    messages: 100,
    webhooks: null,
    channels: null,
    retentionDays: null,
  }),
}));

vi.mock("@/lib/billing/paddle", () => ({
  isBillingEnabled: mocks.isBillingEnabled,
}));

vi.mock("@/lib/logger", () => {
  const logger = {
    child: mocks.loggerChild,
    warn: vi.fn(),
    info: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  };
  mocks.loggerChild.mockImplementation(() => logger);
  return { logger };
});

type MockWebhook = {
  id: string;
  organizationId: string;
  publicId: string;
  enabled: boolean;
  requireAuth: boolean;
  apiKeyHash: string;
  extractMode: "auto" | "none" | "template";
  titleTemplate: string | null;
  messageTemplate: string | null;
  tagsTemplate: string | null;
  priorityTemplate: string | null;
  channels: Array<{
    channelId: string;
    enabled: boolean;
    filter: unknown;
    channel: { id: string; enabled: boolean };
  }>;
  subscription: {
    plan: string;
    currentPeriodStart: Date | null;
    overrideMessageLimit: number | null;
    overrideWebhookLimit: number | null;
    overrideChannelLimit: number | null;
    overrideRetentionDays: number | null;
    purchasedPacks: number;
  };
};

function buildWebhook(overrides: Partial<MockWebhook> = {}): MockWebhook {
  return {
    id: "wh_1",
    organizationId: "org_1",
    publicId: "public_1",
    enabled: true,
    requireAuth: false,
    apiKeyHash: hashApiKey("secret-key"),
    extractMode: "auto",
    titleTemplate: null,
    messageTemplate: null,
    tagsTemplate: null,
    priorityTemplate: null,
    channels: [],
    subscription: {
      plan: "free",
      currentPeriodStart: null,
      overrideMessageLimit: null,
      overrideWebhookLimit: null,
      overrideChannelLimit: null,
      overrideRetentionDays: null,
      purchasedPacks: 0,
    },
    ...overrides,
  };
}

describe("POST /n/:publicId - webhook receiver", () => {
  beforeEach(() => {
    mocks.getCachedWebhook.mockReset();
    mocks.persistMessage.mockReset();
    mocks.persistMessage.mockResolvedValue({ messageId: "msg_default" });
    mocks.evaluateFilter.mockReset();
    mocks.evaluateFilter.mockImplementation((...args: unknown[]) => args[1] !== "reject");
    mocks.checkQuota.mockReset();
    mocks.checkQuota.mockResolvedValue({ allowed: true });
    mocks.countMessages.mockReset();
    mocks.countMessages.mockResolvedValue(0);
    mocks.isBillingEnabled.mockReset();
    mocks.isBillingEnabled.mockReturnValue(false);
    delete process.env.WEBHOOK_MAX_BODY_BYTES;
    delete process.env.WEBHOOK_MAX_HOPS;
  });

  it("returns 404 for unknown publicId", async () => {
    mocks.getCachedWebhook.mockResolvedValue(null);

    const { POST } = await import("@/app/n/[publicId]/route");
    const res = await POST(
      new NextRequest("https://notifex.test/n/missing", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message: "test" }),
      }),
      { params: Promise.resolve({ publicId: "missing" }) }
    );

    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({ error: "Not found" });
  });

  it("rejects missing bearer auth when the webhook requires authentication", async () => {
    mocks.getCachedWebhook.mockResolvedValue(buildWebhook({ requireAuth: true }));

    const { POST } = await import("@/app/n/[publicId]/route");
    const res = await POST(
      new NextRequest("https://notifex.test/n/protected", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message: "test" }),
      }),
      { params: Promise.resolve({ publicId: "protected" }) }
    );

    expect(res.status).toBe(401);
    await expect(res.json()).resolves.toEqual({
      error: "Missing or invalid Authorization header",
    });
  });

  it("rejects invalid API keys using the timing-safe check path", async () => {
    mocks.getCachedWebhook.mockResolvedValue(
      buildWebhook({ requireAuth: true, apiKeyHash: hashApiKey("the-real-key") })
    );

    const { POST } = await import("@/app/n/[publicId]/route");
    const res = await POST(
      new NextRequest("https://notifex.test/n/protected", {
        method: "POST",
        headers: {
          authorization: "Bearer wrong-key",
          "content-type": "application/json",
        },
        body: JSON.stringify({ message: "test" }),
      }),
      { params: Promise.resolve({ publicId: "protected" }) }
    );

    expect(res.status).toBe(401);
    await expect(res.json()).resolves.toEqual({ error: "Invalid API key" });
  });

  it("accepts a valid API key by matching the stored hash", async () => {
    mocks.persistMessage.mockResolvedValue({ messageId: "msg_auth" });
    mocks.getCachedWebhook.mockResolvedValue(
      buildWebhook({ requireAuth: true, apiKeyHash: hashApiKey("the-real-key") })
    );

    const { POST } = await import("@/app/n/[publicId]/route");
    const res = await POST(
      new NextRequest("https://notifex.test/n/protected", {
        method: "POST",
        headers: {
          authorization: "Bearer the-real-key",
          "content-type": "application/json",
        },
        body: JSON.stringify({ message: "test" }),
      }),
      { params: Promise.resolve({ publicId: "protected" }) }
    );

    expect(res.status).toBe(201);
  });

  it("rejects a multi-byte key (UTF-8 byte length != char length) without crashing", async () => {
    // "clé-sécrète" has accented Latin-1 chars: fewer UTF-16 code units than
    // UTF-8 bytes. Comparing fixed-size hash digests avoids the RangeError the
    // old string-length pre-check + timingSafeEqual pair would have thrown.
    mocks.getCachedWebhook.mockResolvedValue(
      buildWebhook({ requireAuth: true, apiKeyHash: hashApiKey("the-real-key") })
    );

    const { POST } = await import("@/app/n/[publicId]/route");
    const res = await POST(
      new NextRequest("https://notifex.test/n/protected", {
        method: "POST",
        headers: {
          authorization: "Bearer clé-sécrète",
          "content-type": "application/json",
        },
        body: JSON.stringify({ message: "test" }),
      }),
      { params: Promise.resolve({ publicId: "protected" }) }
    );

    expect(res.status).toBe(401);
    await expect(res.json()).resolves.toEqual({ error: "Invalid API key" });
  });

  it("returns 403 when the webhook is disabled", async () => {
    mocks.getCachedWebhook.mockResolvedValue(buildWebhook({ enabled: false }));

    const { POST } = await import("@/app/n/[publicId]/route");
    const res = await POST(
      new NextRequest("https://notifex.test/n/disabled", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message: "test" }),
      }),
      { params: Promise.resolve({ publicId: "disabled" }) }
    );

    expect(res.status).toBe(403);
    await expect(res.json()).resolves.toEqual({ error: "Webhook is disabled" });
  });

  it("returns 400 for invalid JSON bodies", async () => {
    mocks.getCachedWebhook.mockResolvedValue(buildWebhook());

    const { POST } = await import("@/app/n/[publicId]/route");
    const res = await POST(
      new NextRequest("https://notifex.test/n/public_1", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "not-json{{",
      }),
      { params: Promise.resolve({ publicId: "public_1" }) }
    );

    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: "Invalid JSON body" });
  });

  it("parses native JSON payloads, filters channels, and persists with matching channel ids", async () => {
    mocks.persistMessage.mockResolvedValue({ messageId: "msg_1" });
    mocks.getCachedWebhook.mockResolvedValue(
      buildWebhook({
        channels: [
          {
            channelId: "ch_enabled",
            enabled: true,
            filter: "match",
            channel: { id: "ch_enabled", enabled: true },
          },
          {
            channelId: "ch_rejected",
            enabled: true,
            filter: "reject",
            channel: { id: "ch_rejected", enabled: true },
          },
          {
            channelId: "ch_disabled",
            enabled: false,
            filter: "match",
            channel: { id: "ch_disabled", enabled: true },
          },
        ],
      })
    );

    const bodyObj = {
      title: "CPU Alert",
      message: "usage high",
      priority: 3.6,
      tags: "infra",
      extra: { region: "eu-west-1" },
    };
    const { POST } = await import("@/app/n/[publicId]/route");
    const res = await POST(
      new NextRequest("https://notifex.test/n/public_1", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(bodyObj),
      }),
      { params: Promise.resolve({ publicId: "public_1" }) }
    );

    expect(res.status).toBe(201);
    await expect(res.json()).resolves.toEqual({ messageId: "msg_1" });
    expect(mocks.evaluateFilter).toHaveBeenCalledTimes(2);
    expect(mocks.persistMessage).toHaveBeenCalledWith({
      webhookId: "wh_1",
      title: "CPU Alert",
      message: "usage high",
      priority: 4,
      tags: ["infra"],
      payload: bodyObj,
      // Raw request text is reused verbatim for the jsonb insert (no re-serialize).
      payloadJson: JSON.stringify(bodyObj),
      headers: { "content-type": "application/json" },
      channelIds: ["ch_enabled"],
      trace: ["public_1"],
    });
  });

  it("strips NUL bytes and \\u0000 escapes so Postgres text/jsonb accept the payload", async () => {
    mocks.persistMessage.mockResolvedValue({ messageId: "msg_1" });
    mocks.getCachedWebhook.mockResolvedValue(buildWebhook({}));

    const { POST } = await import("@/app/n/[publicId]/route");
    const res = await POST(
      new NextRequest("https://notifex.test/n/public_1", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: '{"title":"a\\u0000b","message":"x\u0000y"}',
      }),
      { params: Promise.resolve({ publicId: "public_1" }) }
    );

    expect(res.status).toBe(201);
    const call = mocks.persistMessage.mock.calls[0][0];
    expect(call.title).toBe("ab");
    expect(call.message).toBe("xy");
    expect(call.payloadJson).not.toMatch(/\u0000|\\u0000/);
  });

  describe("crafted bodies that Postgres would reject never throw", () => {
    async function send(body: string, contentType = "application/json") {
      mocks.persistMessage.mockResolvedValue({ messageId: "msg_1" });
      mocks.getCachedWebhook.mockResolvedValue(buildWebhook({}));
      const { POST } = await import("@/app/n/[publicId]/route");
      return POST(
        new NextRequest("https://notifex.test/n/public_1", {
          method: "POST",
          headers: { "content-type": contentType },
          body,
        }),
        { params: Promise.resolve({ publicId: "public_1" }) }
      );
    }

    it("strips a \\u0000 escape that only forms after stripping raw NULs", async () => {
      const res = await send('{"message":"a\\\u0000u0000b","k\\u0000":"v"}');
      expect(res.status).toBe(201);
      const call = mocks.persistMessage.mock.calls[0][0];
      expect(call.message).toBe("ab");
      expect(call.payloadJson).not.toMatch(/\u0000|\\u0000/);
      expect(JSON.parse(call.payloadJson)).toEqual({ message: "ab", k: "v" });
    });

    it("does not store raw text whose dropped duplicate key still holds a NUL escape", async () => {
      const res = await send('{"a":"\\u0000","a":"x","b":"\\ud800","b":"y"}');
      expect(res.status).toBe(201);
      expect(mocks.persistMessage.mock.calls[0][0].payloadJson).toBe('{"a":"x","b":"y"}');
    });

    it("does not store raw text whose dropped duplicate key is nested too deeply for jsonb", async () => {
      const res = await send(`{"a":${"[".repeat(20_000)}${"]".repeat(20_000)},"a":1}`);
      expect(res.status).toBe(201);
      expect(mocks.persistMessage.mock.calls[0][0].payloadJson).toBe('{"a":1}');
    });

    it("accepts an empty body, for example a heartbeat ping", async () => {
      const res = await send("", "text/plain");
      expect(res.status).toBe(201);
      expect(mocks.persistMessage.mock.calls[0][0]).toMatchObject({ message: "Empty message received.", payload: null });
    });

    describe("form bodies with a payload field", () => {
      const FORM = "application/x-www-form-urlencoded";
      const stored = () => mocks.persistMessage.mock.calls[0][0];

      it("reads the field as the JSON body", async () => {
        const json = '{"title":"Größe & more","message":"50% done"}';
        const res = await send(`token=x&${new URLSearchParams({ payload: json })}`, FORM);
        expect(res.status).toBe(201);
        expect(stored()).toMatchObject({ title: "Größe & more", message: "50% done", payloadJson: json });
        expect(stored().payload).toEqual(JSON.parse(json));
        // The Forward channel sends the JSON on with these headers.
        expect(stored().headers["content-type"]).toBe("application/json");
      });

      it("still sanitizes the field", async () => {
        const res = await send(String(new URLSearchParams({ payload: '{"message":"a\\u0000b"}' })), FORM);
        expect(res.status).toBe(201);
        expect(stored().payloadJson).toBe('{"message":"ab"}');
      });

      it("keeps everything else as text", async () => {
        for (const [body, type] of [
          ["payload=hello", FORM],
          ["payload=%7Bbroken", FORM],
          ["payload=%5B%7B%7D%5D", FORM],
          ["a=1&b=2", FORM],
          ["payload=%7B%22a%22%3A1%7D", "text/plain"],
        ]) {
          mocks.persistMessage.mockClear();
          expect((await send(body, type)).status).toBe(201);
          expect(stored()).toMatchObject({ message: body, payload: null });
        }
      });
    });

    it("answers 400, not 500, for the escape-reassembly body from the review", async () => {
      const res = await send('{"message":"a\\u00\\u000000b"}');
      expect(res.status).toBe(400);
    });

    it("repairs lone surrogate escapes in values and keys", async () => {
      const res = await send('{"message":"x\\ud800y","\\udc00":"v"}');
      expect(res.status).toBe(201);
      const call = mocks.persistMessage.mock.calls[0][0];
      expect(call.message).toBe("x\uFFFDy");
      expect(call.payloadJson).not.toMatch(/\\ud[89a-f]/i);
    });

    it("rejects numbers out of range with 400", async () => {
      const res = await send('{"message":"m","n":[1e999999]}');
      expect(res.status).toBe(400);
      await expect(res.json()).resolves.toEqual({ error: "JSON body contains a number out of range" });
      expect(mocks.persistMessage).not.toHaveBeenCalled();
    });

    it("re-serializes number literals jsonb rejects but V8 reads as finite", async () => {
      const res = await send('{"message":"m","n":1e-2000}');
      expect(res.status).toBe(201);
      expect(mocks.persistMessage.mock.calls[0][0].payloadJson).toBe('{"message":"m","n":0}');
    });

    it("rejects deep nesting with 400 instead of a RangeError", async () => {
      const depth = 150_000;
      const res = await send(`{"a":${"[".repeat(depth)}${"]".repeat(depth)}}`);
      expect(res.status).toBe(400);
      await expect(res.json()).resolves.toEqual({ error: "JSON body is nested too deeply" });
    });

    it("keeps the raw body for ordinary JSON", async () => {
      const raw = '{"message":"m","sha":"e1234567","n":[1.5e10]}';
      const res = await send(raw);
      expect(res.status).toBe(201);
      expect(mocks.persistMessage.mock.calls[0][0].payloadJson).toBe(raw);
    });

    it("strips NULs from text bodies", async () => {
      const res = await send("a\u0000b", "text/plain");
      expect(res.status).toBe(201);
      const call = mocks.persistMessage.mock.calls[0][0];
      expect(call.message).toBe("ab");
      expect(call.payload).toBeNull();
    });

    it("bounds tags from the payload", async () => {
      const tags = Array.from({ length: 50_000 }, (_, i) => `t${i}`);
      const res = await send(JSON.stringify({ message: "m", tags }));
      expect(res.status).toBe(201);
      expect(mocks.persistMessage.mock.calls[0][0].tags).toHaveLength(20);
    });
  });

  describe("JSON array bodies", () => {
    async function send(body: string, contentType = "application/json") {
      let n = 0;
      mocks.persistMessage.mockImplementation(async () => ({ messageId: `msg_${++n}` }));
      mocks.getCachedWebhook.mockResolvedValue(
        buildWebhook({ channels: [{ channelId: "ch_1", enabled: true, filter: null, channel: { id: "ch_1", enabled: true } }] })
      );
      const { POST } = await import("@/app/n/[publicId]/route");
      return POST(
        new NextRequest("https://notifex.test/n/public_1", {
          method: "POST",
          headers: { "content-type": contentType },
          body,
        }),
        { params: Promise.resolve({ publicId: "public_1" }) }
      );
    }
    const stored = () => mocks.persistMessage.mock.calls.map((c) => c[0]);

    it("stores one message per item, each with its own payload, extraction and channels", async () => {
      const res = await send('[{"title":"First","message":"a"},{"title":"Second","message":"b","n":1e2}]');
      expect(res.status).toBe(201);
      expect(await res.json()).toEqual({ messageIds: ["msg_1", "msg_2"] });
      expect(stored().map((m) => m.title)).toEqual(["First", "Second"]);
      expect(stored()[1].payload).toEqual({ title: "Second", message: "b", n: 100 });
      // Never the raw request text: that is the whole array.
      expect(JSON.parse(stored()[1].payloadJson)).toEqual({ title: "Second", message: "b", n: 100 });
      expect(stored().map((m) => m.channelIds)).toEqual([["ch_1"], ["ch_1"]]);
    });

    it("hands each item of a Helius delivery to the Helius source", async () => {
      const tx = (signature: string, description: string) => ({
        signature, description, type: "TRANSFER", source: "SYSTEM_PROGRAM",
        feePayer: "CKs1E69a2e9TmH4mKKLrXFF8kD3ZnwKjoEuXa6sz9WqX", slot: 1, accountData: [],
      });
      await send(JSON.stringify([tx("sigA", "A sent 1 SOL to B"), tx("sigB", "B sent 2 SOL to C")]));
      expect(stored().map((m) => m.title)).toEqual(["A sent 1 SOL to B", "B sent 2 SOL to C"]);
      expect(stored().every((m) => m.tags.includes("helius"))).toBe(true);
    });

    it("keeps answering a single object with messageId", async () => {
      const res = await send('{"title":"One"}');
      expect(await res.json()).toEqual({ messageId: "msg_1" });
    });

    it("accepts an array without a JSON content type (curl -d)", async () => {
      const res = await send('[{"title":"First"}]', "application/x-www-form-urlencoded");
      expect(await res.json()).toEqual({ messageIds: ["msg_1"] });
    });

    it("answers an empty array with no messages", async () => {
      const res = await send("[]");
      expect(res.status).toBe(201);
      expect(await res.json()).toEqual({ messageIds: [] });
      expect(mocks.persistMessage).not.toHaveBeenCalled();
    });

    it("rejects more than 20 items without storing any", async () => {
      const res = await send(JSON.stringify(Array.from({ length: 21 }, (_, i) => ({ title: `t${i}` }))));
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "JSON array has more than 20 items", limit: 20 });
      expect(mocks.persistMessage).not.toHaveBeenCalled();
      expect((await send(JSON.stringify(Array.from({ length: 20 }, () => ({ title: "t" }))))).status).toBe(201);
    });

    it("rejects a declared array with an item that is not an object, and stores nothing", async () => {
      for (const body of ['[{"title":"ok"},"text"]', "[1,2]", "[[]]", "[null]"]) {
        const res = await send(body);
        expect(res.status).toBe(400);
        expect(await res.json()).toEqual({ error: "JSON array items must be objects" });
      }
      expect(mocks.persistMessage).not.toHaveBeenCalled();
    });

    it("rejects the whole array when one item cannot be stored", async () => {
      const deep = `${"[".repeat(70)}${"]".repeat(70)}`;
      const res = await send(`[{"title":"ok"},{"deep":${deep}}]`);
      expect(res.status).toBe(400);
      expect(mocks.persistMessage).not.toHaveBeenCalled();
    });

    it("still rejects a declared JSON scalar", async () => {
      const res = await send('"just a string"');
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "JSON body must be an object or an array of objects" });
    });

    it("rejects a batch that does not fit into the remaining quota, and stores nothing", async () => {
      const items = (n: number) => JSON.stringify(Array.from({ length: n }, () => ({ title: "t" })));
      mocks.checkQuota.mockResolvedValue({ allowed: true, limit: 100, usage: 95, plan: "free" });

      const res = await send(items(6));
      expect(res.status).toBe(429);
      expect(await res.json()).toEqual({ error: "Message quota exceeded", limit: 100, usage: 95, plan: "free" });
      expect(mocks.persistMessage).not.toHaveBeenCalled();

      expect((await send(items(5))).status).toBe(201);
      expect(mocks.persistMessage).toHaveBeenCalledTimes(5);
    });

    it("extracts and filters every item before storing the first", async () => {
      // An item whose filter evaluation throws must not leave the items before it stored.
      mocks.evaluateFilter.mockImplementation((...args: unknown[]) => {
        if ((args[0] as { title: string }).title === "boom") throw new Error("filter blew up");
        return true;
      });
      await expect(send('[{"title":"ok"},{"title":"boom"}]')).rejects.toThrow("filter blew up");
      expect(mocks.persistMessage).not.toHaveBeenCalled();
    });

    it("leaves undeclared text that only looks like an array as plain text", async () => {
      const tooMany = JSON.stringify(Array.from({ length: 21 }, () => ({ title: "t" })));
      for (const body of ["[ERROR] disk full on db-1", "[1,2,3]", '[{"a":1},2]', "[]", tooMany]) {
        mocks.persistMessage.mockClear();
        const res = await send(body, "text/plain");
        expect(res.status).toBe(201);
        expect(await res.json()).toEqual({ messageId: "msg_1" });
        expect(stored()[0].payload).toBeNull();
        expect(stored()[0].message).toBe(body);
      }
    });
  });

  it("parses a JSON object body sent without a JSON content type (curl -d)", async () => {
    mocks.persistMessage.mockResolvedValue({ messageId: "msg_1" });
    mocks.getCachedWebhook.mockResolvedValue(buildWebhook({}));

    const { POST } = await import("@/app/n/[publicId]/route");
    const res = await POST(
      new NextRequest("https://notifex.test/n/public_1", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: '{"title":"Deploy","message":"done","env":"prod"}',
      }),
      { params: Promise.resolve({ publicId: "public_1" }) }
    );

    expect(res.status).toBe(201);
    const call = mocks.persistMessage.mock.calls[0][0];
    expect(call.title).toBe("Deploy");
    expect(call.payload).toEqual({ title: "Deploy", message: "done", env: "prod" });
  });

  it("treats an undeclared body that is not valid JSON as plain text", async () => {
    mocks.persistMessage.mockResolvedValue({ messageId: "msg_1" });
    mocks.getCachedWebhook.mockResolvedValue(buildWebhook({}));

    const { POST } = await import("@/app/n/[publicId]/route");
    const res = await POST(
      new NextRequest("https://notifex.test/n/public_1", {
        method: "POST",
        headers: { "content-type": "text/plain" },
        body: "{not json} backup finished",
      }),
      { params: Promise.resolve({ publicId: "public_1" }) }
    );

    expect(res.status).toBe(201);
    const call = mocks.persistMessage.mock.calls[0][0];
    expect(call.payload).toBeNull();
    expect(call.message).toContain("backup finished");
  });

  it("normalizes Slack-compatible JSON payloads and passes no channel ids when nothing matches", async () => {
    mocks.persistMessage.mockResolvedValue({ messageId: "msg_slack" });

    mocks.getCachedWebhook.mockResolvedValue(
      buildWebhook({
        channels: [
          {
            channelId: "ch_rejected",
            enabled: true,
            filter: "reject",
            channel: { id: "ch_rejected", enabled: true },
          },
        ],
      })
    );

    const bodyObj = {
      text: "Slack body",
      attachments: [{ title: "Slack title" }],
      tags: ["ops", 123],
    };
    const { POST } = await import("@/app/n/[publicId]/route");
    const res = await POST(
      new NextRequest("https://notifex.test/n/public_1", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(bodyObj),
      }),
      { params: Promise.resolve({ publicId: "public_1" }) }
    );

    expect(res.status).toBe(201);
    expect(mocks.persistMessage).toHaveBeenCalledWith({
      webhookId: "wh_1",
      title: "Slack title",
      message: "Slack body",
      priority: null,
      tags: ["ops"],
      payload: bodyObj,
      payloadJson: JSON.stringify(bodyObj),
      headers: { "content-type": "application/json" },
      channelIds: [],
      trace: ["public_1"],
    });
  });

  it("parses plain text mode from request headers", async () => {
    mocks.persistMessage.mockResolvedValue({ messageId: "msg_text" });
    mocks.getCachedWebhook.mockResolvedValue(buildWebhook());

    const { POST } = await import("@/app/n/[publicId]/route");
    const res = await POST(
      new NextRequest("https://notifex.test/n/public_1", {
        method: "POST",
        headers: {
          "content-type": "text/plain",
          "x-title": "Text alert",
          "x-priority": "not-a-number",
          "x-tags": "ops,  urgent ,,",
        },
        body: "plain body",
      }),
      { params: Promise.resolve({ publicId: "public_1" }) }
    );

    expect(res.status).toBe(201);
    expect(mocks.persistMessage).toHaveBeenCalledWith({
      webhookId: "wh_1",
      title: "Text alert",
      message: "plain body",
      priority: null,
      tags: ["ops", "urgent"],
      payload: null,
      headers: {
        "content-type": "text/plain",
        "x-priority": "not-a-number",
        "x-tags": "ops,  urgent ,,",
        "x-title": "Text alert",
      },
      channelIds: [],
      trace: ["public_1"],
    });
  });

  it("falls back to body/msg fields and default plain-text title when native fields are sparse", async () => {
    mocks.persistMessage
      .mockResolvedValueOnce({ messageId: "msg_body" })
      .mockResolvedValueOnce({ messageId: "msg_msg" })
      .mockResolvedValueOnce({ messageId: "msg_plain" });

    mocks.getCachedWebhook.mockResolvedValue(buildWebhook());

    const { POST } = await import("@/app/n/[publicId]/route");

    await POST(
      new NextRequest("https://notifex.test/n/public_1", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ body: "body field" }),
      }),
      { params: Promise.resolve({ publicId: "public_1" }) }
    );
    await POST(
      new NextRequest("https://notifex.test/n/public_1", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ msg: "msg field", tags: ["ok", 1] }),
      }),
      { params: Promise.resolve({ publicId: "public_1" }) }
    );
    await POST(
      new NextRequest("https://notifex.test/n/public_1", {
        method: "POST",
        body: "plain body",
      }),
      { params: Promise.resolve({ publicId: "public_1" }) }
    );

    expect(mocks.persistMessage).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        title: null,
        message: "body field",
        tags: [],
      })
    );
    expect(mocks.persistMessage).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        title: null,
        message: "msg field",
        tags: ["ok"],
      })
    );
    expect(mocks.persistMessage).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({
        title: null,
        message: "plain body",
        tags: [],
      })
    );
  });

  it("returns 413 when the body exceeds WEBHOOK_MAX_BODY_BYTES", async () => {
    process.env.WEBHOOK_MAX_BODY_BYTES = "64";
    mocks.getCachedWebhook.mockResolvedValue(buildWebhook());

    const { POST } = await import("@/app/n/[publicId]/route");
    const oversizedBody = JSON.stringify({ message: "x".repeat(1024) });
    const res = await POST(
      new NextRequest("https://notifex.test/n/public_1", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: oversizedBody,
      }),
      { params: Promise.resolve({ publicId: "public_1" }) }
    );

    expect(res.status).toBe(413);
    await expect(res.json()).resolves.toEqual({
      error: "Payload too large",
      limit: 64,
    });
    expect(mocks.persistMessage).not.toHaveBeenCalled();
  });

  it("rejects over-quota requests before parsing the body", async () => {
    mocks.isBillingEnabled.mockReturnValue(true);
    mocks.checkQuota.mockResolvedValue({
      allowed: false,
      limit: 100,
      usage: 150,
      plan: "free",
    });
    mocks.getCachedWebhook.mockResolvedValue(buildWebhook());

    const { POST } = await import("@/app/n/[publicId]/route");
    const res = await POST(
      new NextRequest("https://notifex.test/n/public_1", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "this is not valid JSON but should never be parsed",
      }),
      { params: Promise.resolve({ publicId: "public_1" }) }
    );

    expect(res.status).toBe(429);
    await expect(res.json()).resolves.toEqual({
      error: "Message quota exceeded",
      limit: 100,
      usage: 150,
      plan: "free",
    });
    expect(mocks.persistMessage).not.toHaveBeenCalled();
  });

  it("rejects with 508 when the verified trace length reaches the hop limit", async () => {
    process.env.BETTER_AUTH_SECRET = "test-secret";
    process.env.WEBHOOK_MAX_HOPS = "3";
    mocks.getCachedWebhook.mockResolvedValue(buildWebhook());

    const { signTrace, __resetKeyCacheForTests } = await import(
      "@/lib/webhook-loop/hops"
    );
    __resetKeyCacheForTests();
    const trace = signTrace(["pub_other_1", "pub_other_2", "pub_other_3"]);

    const { POST } = await import("@/app/n/[publicId]/route");
    const res = await POST(
      new NextRequest("https://notifex.test/n/public_1", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-alphorn-trace": trace,
        },
        body: JSON.stringify({ message: "looping" }),
      }),
      { params: Promise.resolve({ publicId: "public_1" }) },
    );

    expect(res.status).toBe(508);
    expect(mocks.persistMessage).not.toHaveBeenCalled();
  });

  it("rejects with 508 when the verified trace already contains this webhook's publicId", async () => {
    process.env.BETTER_AUTH_SECRET = "test-secret";
    mocks.getCachedWebhook.mockResolvedValue(buildWebhook());

    const { signTrace, __resetKeyCacheForTests } = await import(
      "@/lib/webhook-loop/hops"
    );
    __resetKeyCacheForTests();
    const trace = signTrace(["public_1"]);

    const { POST } = await import("@/app/n/[publicId]/route");
    const res = await POST(
      new NextRequest("https://notifex.test/n/public_1", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-alphorn-trace": trace,
        },
        body: JSON.stringify({ message: "self in trace" }),
      }),
      { params: Promise.resolve({ publicId: "public_1" }) },
    );

    expect(res.status).toBe(508);
    expect(mocks.persistMessage).not.toHaveBeenCalled();
  });

  it("ignores an invalid trace signature and treats the trace as empty", async () => {
    process.env.BETTER_AUTH_SECRET = "test-secret";
    mocks.persistMessage.mockResolvedValue({ messageId: "msg_spoof" });
    mocks.getCachedWebhook.mockResolvedValue(buildWebhook());

    const { POST } = await import("@/app/n/[publicId]/route");
    const res = await POST(
      new NextRequest("https://notifex.test/n/public_1", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-alphorn-trace": "totally.bogus",
        },
        body: JSON.stringify({ message: "spoofed" }),
      }),
      { params: Promise.resolve({ publicId: "public_1" }) },
    );

    expect(res.status).toBe(201);
    expect(mocks.persistMessage).toHaveBeenCalledWith(
      expect.objectContaining({ trace: ["public_1"] }),
    );
  });

  it("propagates the verified trace forward with this webhook's publicId appended", async () => {
    process.env.BETTER_AUTH_SECRET = "test-secret";
    mocks.persistMessage.mockResolvedValue({ messageId: "msg_chain" });
    mocks.getCachedWebhook.mockResolvedValue(buildWebhook());

    const { signTrace, __resetKeyCacheForTests } = await import(
      "@/lib/webhook-loop/hops"
    );
    __resetKeyCacheForTests();
    const trace = signTrace(["pub_upstream"]);

    const { POST } = await import("@/app/n/[publicId]/route");
    const res = await POST(
      new NextRequest("https://notifex.test/n/public_1", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-alphorn-trace": trace,
        },
        body: JSON.stringify({ message: "chain" }),
      }),
      { params: Promise.resolve({ publicId: "public_1" }) },
    );

    expect(res.status).toBe(201);
    expect(mocks.persistMessage).toHaveBeenCalledWith(
      expect.objectContaining({ trace: ["pub_upstream", "public_1"] }),
    );
  });
});
