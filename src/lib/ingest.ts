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

class UnstorableJsonError extends Error {}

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
  let title: string | null;
  let messageText: string;
  let priority: number | null;
  let tags: string[];
  let payload: Record<string, unknown> | null;
  // Reuse the raw request text for the jsonb insert instead of re-serializing
  // the parsed object. Only safe when payload is exactly JSON.parse(rawBody)
  // (a plain object) that sanitizeParsedBody left untouched and that has no
  // suspect number literals - set alongside payload in the JSON branch only.
  let payloadJson: string | undefined;

  // Any "json" content type (incl. application/*+json) is parsed as JSON, and
  // so is an undeclared body that looks like an object: `curl -d '{...}'`
  // sends application/x-www-form-urlencoded. Only a declared JSON body is
  // rejected when it does not parse; anything else falls back to plain text.
  const declaredJson = contentType.includes("json");
  let body: Record<string, unknown> | null = null;
  if (declaredJson || /^\s*\{/.test(rawBody)) {
    let parsed: unknown;
    try {
      parsed = rawBody ? JSON.parse(rawBody) : null;
    } catch {
      if (declaredJson) {
        logger.info({ webhookId: webhook.id, contentType }, "Invalid JSON body");
        return NextResponse.json(
          { error: "Invalid JSON body" },
          { status: 400 }
        );
      }
    }
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      body = parsed as Record<string, unknown>;
    } else if (declaredJson) {
      logger.info(
        { webhookId: webhook.id, contentType },
        "JSON body must be an object",
      );
      return NextResponse.json(
        { error: "JSON body must be an object" },
        { status: 400 },
      );
    }
  }

  let bodyChanged = false;
  if (body) {
    try {
      bodyChanged = sanitizeParsedBody(body);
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

  if (body) {
    const extracted = extractFromPayload({
      body,
      headers,
      mode: webhook.extractMode,
      templates: {
        titleTemplate: webhook.titleTemplate,
        messageTemplate: webhook.messageTemplate,
        tagsTemplate: webhook.tagsTemplate,
        priorityTemplate: webhook.priorityTemplate,
      },
      fallback: isSlackPayload(body) ? normalizeSlackPayload(body) : undefined,
    });
    title = extracted.title;
    messageText = extracted.message;
    priority = extracted.priority;
    tags = extracted.tags;
    payload = body;
    payloadJson =
      bodyChanged || SUSPECT_NUMBER.test(rawBody) || SUSPECT_ESCAPE.test(rawBody)
        ? JSON.stringify(body)
        : rawBody;
  } else {
    const extracted = extractFromText(rawBody.toWellFormed(), req.headers);
    title = extracted.title;
    messageText = extracted.message;
    priority = extracted.priority;
    tags = extracted.tags;
    payload = null;
  }

  const filterMessage = { title, message: messageText, priority, tags, payload };

  const enabledChannels = webhook.channels.filter(
    (wc) =>
      wc.enabled &&
      wc.channel.enabled &&
      evaluateFilter(filterMessage, wc.filter as FilterDefinition | null)
  );

  const { messageId } = await persistMessageAndEnqueueDeliveries({
    webhookId: webhook.id,
    title,
    message: messageText,
    priority,
    tags,
    payload,
    payloadJson,
    headers: pickForwardHeaders(headers),
    channelIds: enabledChannels.map((wc) => wc.channelId),
    trace,
  });

  logger.info(
    { messageId, deliveryCount: enabledChannels.length },
    "Webhook processed",
  );

  return NextResponse.json({ messageId }, { status: 201 });
}
