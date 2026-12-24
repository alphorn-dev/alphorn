import { NextResponse } from "next/server";
import { evaluateFilter } from "@/lib/filter";
import type { FilterDefinition } from "@/lib/filter/schema";
import type { logger as rootLogger } from "@/lib/logger";
import { isSlackPayload, normalizeSlackPayload } from "@/lib/slack-compat";
import { extractFromPayload, extractFromText } from "@/lib/webhook-extract";
import { pickForwardHeaders } from "@/lib/forward-headers";
import { checkMessageQuotaForSubscription } from "@/lib/billing/subscription";
import { persistMessageAndEnqueueDeliveries } from "@/lib/delivery";
import type { CachedWebhook } from "@/lib/webhook-cache";
import {
  getWebhookBodyLimit,
  PayloadTooLargeError,
  readBodyWithLimit,
} from "@/lib/http/body-limit";

// Postgres jsonb is stricter than JSON.parse: no U+0000, no lone surrogates,
// no Infinity, numeric exponents within +-1000, and very deep input would make
// JSON.stringify throw. Caller input must end in a 400 or 201, never a 500.
const MAX_JSON_DEPTH = 64;
// Number literals V8 reads fine but jsonb rejects: exponents beyond +-1000
// (1e-2000 parses to 0) and very long digit runs. Can match inside strings
// too: a false positive only costs a re-serialize. The lookbehind tries each
// digit run once; without it a body of 299-digit runs costs ~300 steps per digit.
const SUSPECT_NUMBER = /(?<!\d)\d{300}|[:,[]\s*-?[\d.]+[eE][+-]?\d{4}/;

// Escapes jsonb rejects (NUL, lone surrogates) can survive in the raw text even when the
// parsed body is clean: a duplicate key's earlier value is dropped by JSON.parse.
const SUSPECT_ESCAPE = /\\u0000|\\u[dD][89a-fA-F]/;

// Nesting a dropped duplicate key can hide the same way; jsonb runs out of stack at some
// thousand levels. Counts opening brackets only: a payload with many objects just costs a re-serialize.
const MAX_RAW_BRACKETS = 1000;

class UnstorableJsonError extends Error {}

// Items of one JSON array body. Each becomes a message of its own and counts against the
// plan's quota: a batch that does not fit into what is left of it is rejected as a whole.
const MAX_BATCH_ITEMS = 20;

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cleanString(value: string): string {
  const s = value.includes("\u0000") ? value.replaceAll("\u0000", "") : value;
  return s.isWellFormed() ? s : s.toWellFormed();
}

/**
 * One bounded walk over the parsed body: strips U+0000 and repairs lone
 * surrogates in keys and strings (in place), rejects non-finite numbers and
 * nesting deeper than MAX_JSON_DEPTH. Returns whether anything changed.
 */
function sanitizeParsedBody(body: Record<string, unknown>): boolean {
  let changed = false;
  const visit = (value: unknown, depth: number): unknown => {
    if (typeof value === "string") {
      const clean = cleanString(value);
      if (clean !== value) changed = true;
      return clean;
    }
    if (typeof value === "number") {
      if (!Number.isFinite(value)) {
        throw new UnstorableJsonError("JSON body contains a number out of range");
      }
      return value;
    }
    if (value === null || typeof value !== "object") return value;
    if (depth >= MAX_JSON_DEPTH) {
      throw new UnstorableJsonError("JSON body is nested too deeply");
    }
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) value[i] = visit(value[i], depth + 1);
      return value;
    }
    const obj = value as Record<string, unknown>;
    for (const key of Object.keys(obj)) {
      const child = visit(obj[key], depth + 1);
      const cleanKey = cleanString(key);
      if (cleanKey !== key) {
        changed = true;
        delete obj[key];
        // defineProperty: a cleaned key may spell "__proto__".
        Object.defineProperty(obj, cleanKey, {
          value: child,
          enumerable: true,
          writable: true,
          configurable: true,
        });
      } else if (child !== obj[key]) {
        obj[key] = child;
      }
    }
    return obj;
  };
  visit(body, 0);
  return changed;
}

/**
 * Shared receiver pipeline after the caller has authenticated the request:
 * quota, body parsing, extraction, filters, persist + enqueue. Used by the
 * public receiver (/n/[publicId]) and the GitHub App endpoint. `rawBody` is
 * passed when the caller already had to read it (e.g. for a signature check).
 */
export async function ingestWebhook({
  webhook,
  req,
  logger,
  trace,
  rawBody: preReadBody,
}: {
  webhook: CachedWebhook;
  req: Request;
  logger: typeof rootLogger;
  trace: string[];
  rawBody?: string;
}): Promise<NextResponse> {
  // Enforce quota before parsing the body so an over-quota caller can't force
  // us to buffer and parse megabytes of payload we're going to reject anyway.
  const quota = await checkMessageQuotaForSubscription(
    webhook.organizationId,
    webhook.subscription,
  );
  if (!quota.allowed) {
    return NextResponse.json(
      {
        error: "Message quota exceeded",
        limit: quota.limit,
        usage: quota.usage,
        plan: quota.plan,
      },
      { status: 429 },
    );
  }

  // Rejections of caller input below log at info: logger.warn is forwarded to
  // Sentry, and anyone holding a publicId could otherwise burn the quota.
  let rawBody: string;
  if (preReadBody !== undefined) {
    rawBody = preReadBody;
  } else {
    const bodyLimit = getWebhookBodyLimit();
    try {
      rawBody = await readBodyWithLimit(req, bodyLimit);
    } catch (err) {
      if (err instanceof PayloadTooLargeError) {
        logger.info(
          { webhookId: webhook.id, limit: err.limit },
          "Payload too large",
        );
        return NextResponse.json(
          { error: "Payload too large", limit: err.limit },
          { status: 413 },
        );
      }
      throw err;
    }
  }

  // Postgres rejects U+0000 in text and jsonb. Strip the raw byte up front (a
  // JSON string can't contain it unescaped either); the escaped form is
  // handled after parsing by sanitizeParsedBody.
  rawBody = rawBody.replaceAll("\u0000", "");

  const contentType = req.headers.get("content-type") || "";

  // Any "json" content type (incl. application/*+json) is parsed as JSON, and
  // so is an undeclared body that looks like an object or an array of objects:
  // `curl -d '{...}'` sends application/x-www-form-urlencoded. Only a declared
  // JSON body is rejected when it does not parse; anything else falls back to
  // plain text. An array is a batch: one message per item (Helius posts its
  // transactions that way).
  const declaredJson = contentType.includes("json");
  let bodies: Record<string, unknown>[] | null = null;
  let batch = false;
  // GitHub (content type "form") and older Slack senders post the JSON object in a form field.
  let jsonText = rawBody;
  let fromForm = false;
  if (contentType.includes("x-www-form-urlencoded") && /(?:^|&)payload=/.test(rawBody)) {
    const field = new URLSearchParams(rawBody).get("payload") ?? "";
    if (/^\s*\{/.test(field)) {
      jsonText = field;
      fromForm = true;
    }
  }
  if (declaredJson || /^\s*[{[]/.test(jsonText)) {
    let parsed: unknown;
    try {
      parsed = jsonText ? JSON.parse(jsonText) : null;
    } catch {
      if (declaredJson) {
        logger.info({ webhookId: webhook.id, contentType }, "Invalid JSON body");
        return NextResponse.json(
          { error: "Invalid JSON body" },
          { status: 400 }
        );
      }
    }
    let error: string | null = null;
    if (isJsonObject(parsed)) {
      bodies = [parsed];
    } else if (Array.isArray(parsed)) {
      if (parsed.length > MAX_BATCH_ITEMS) {
        // Undeclared, it stays what it was before batches existed: text.
        if (declaredJson) {
          logger.info({ webhookId: webhook.id, items: parsed.length }, "JSON array has too many items");
          return NextResponse.json(
            { error: `JSON array has more than ${MAX_BATCH_ITEMS} items`, limit: MAX_BATCH_ITEMS },
            { status: 400 },
          );
        }
      } else if (!parsed.every(isJsonObject)) {
        error = "JSON array items must be objects";
      } else if (declaredJson || parsed.length > 0) {
        // Undeclared `[]` is more likely text than a batch.
        bodies = parsed;
        batch = true;
      }
    } else {
      error = "JSON body must be an object or an array of objects";
    }
    if (error && declaredJson) {
      logger.info({ webhookId: webhook.id, contentType }, error);
      return NextResponse.json({ error }, { status: 400 });
    }
  }

  if (bodies && quota.limit !== undefined && quota.usage !== undefined && quota.usage + bodies.length > quota.limit) {
    return NextResponse.json(
      { error: "Message quota exceeded", limit: quota.limit, usage: quota.usage, plan: quota.plan },
      { status: 429 },
    );
  }

  // Sanitize every item before storing any, so a bad one rejects the whole request.
  const changed: boolean[] = [];
  for (const body of bodies ?? []) {
    try {
      changed.push(sanitizeParsedBody(body));
    } catch (err) {
      if (!(err instanceof UnstorableJsonError)) throw err;
      logger.info({ webhookId: webhook.id }, err.message);
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
  }

  const headers: Record<string, string> = {};
  req.headers.forEach((value, key) => {
    headers[key] = value;
  });
  // The Forward channel sends the stored JSON object with these headers, not the form.
  if (fromForm && bodies) headers["content-type"] = "application/json";

  type Extracted = { title: string | null; message: string; priority: number | null; tags: string[] };
  // Extraction and filters for every item run before anything is stored, so only the
  // database can still fail between two items of a batch.
  const prepare = async (extracted: Extracted, payload: Record<string, unknown> | null, payloadJson?: string) => {
    const channelIds: string[] = [];
    for (const wc of webhook.channels) {
      if (!wc.enabled || !wc.channel.enabled) continue;
      // One filter can take over 100 ms of CPU (see filter/regex.ts): let other requests in between.
      if (wc.filter) await new Promise((resolve) => setImmediate(resolve));
      if (evaluateFilter({ ...extracted, payload }, wc.filter as FilterDefinition | null)) channelIds.push(wc.channelId);
    }
    return { ...extracted, payload, payloadJson, channelIds };
  };
  const store = async (item: Awaited<ReturnType<typeof prepare>>): Promise<string> => {
    const { messageId } = await persistMessageAndEnqueueDeliveries({
      webhookId: webhook.id,
      ...item,
      headers: pickForwardHeaders(headers),
      trace,
    });
    logger.info(
      { messageId, deliveryCount: item.channelIds.length },
      "Webhook processed",
    );
    return messageId;
  };

  if (!bodies) {
    const messageId = await store(await prepare(extractFromText(rawBody.toWellFormed(), req.headers), null));
    return NextResponse.json({ messageId }, { status: 201 });
  }

  const items: Awaited<ReturnType<typeof prepare>>[] = [];
  for (const [i, body] of bodies.entries()) {
    const extracted = extractFromPayload({
      body,
      headers,
      mode: webhook.extractMode,
      source: webhook.extractSource,
      templates: {
        titleTemplate: webhook.titleTemplate,
        messageTemplate: webhook.messageTemplate,
        tagsTemplate: webhook.tagsTemplate,
        priorityTemplate: webhook.priorityTemplate,
      },
      fallback: isSlackPayload(body) ? normalizeSlackPayload(body) : undefined,
    });
    // Reuse the raw request text for the jsonb insert instead of re-serializing
    // the parsed object. Only safe when the payload is exactly JSON.parse(jsonText)
    // (a single plain object, not a batch item) that sanitizeParsedBody left
    // untouched and that has no suspect number literals, escapes or nesting.
    const payloadJson =
      batch ||
      changed[i] ||
      SUSPECT_NUMBER.test(jsonText) ||
      SUSPECT_ESCAPE.test(jsonText) ||
      jsonText.split(/[[{]/, MAX_RAW_BRACKETS + 1).length > MAX_RAW_BRACKETS
        ? JSON.stringify(body)
        : jsonText;
    items.push(await prepare(extracted, body, payloadJson));
  }

  // ponytail: items are stored one after another, not in one transaction. A database error
  // mid-batch answers 500 with the earlier items stored, so a sender's retry repeats them.
  // One statement for the whole batch (unnest in delivery.ts) if that ever matters.
  const messageIds: string[] = [];
  for (const item of items) messageIds.push(await store(item));

  return NextResponse.json(batch ? { messageIds } : { messageId: messageIds[0] }, { status: 201 });
}
