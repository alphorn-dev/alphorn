import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { timingSafeEqual } from "node:crypto";
import pino from "pino";
import * as Sentry from "@sentry/node";
import { prisma } from "../lib/db";
import {
  addConnection,
  removeConnection,
  publish,
} from "../lib/sse/connection-registry";
import { formatSseComment, formatSseEvent } from "../lib/sse/format";
import { clientIp } from "../lib/http/client-ip";
import type { Notification } from "../channels/types";
import type { SseConfig } from "../lib/sse/format";
import { sentryScrubOptions } from "../lib/sentry-scrub";

const logger = pino({
  level: process.env.LOG_LEVEL ?? "info",
  ...(process.env.NODE_ENV !== "production" && {
    transport: {
      target: "pino-pretty",
      options: { colorize: true, singleLine: true },
    },
  }),
});

if (process.env.SENTRY_DSN) {
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    environment: process.env.SENTRY_ENVIRONMENT || "production",
    release: process.env.APP_VERSION,
    ...sentryScrubOptions,
  });
}

const PORT = parseInt(process.env.SSE_PORT || "4000", 10);
const INTERNAL_SECRET = process.env.SSE_INTERNAL_SECRET;
const KEEPALIVE_INTERVAL_MS = 30_000;
const MAX_BODY_BYTES = 1024 * 1024; // 1MB

// The .env.example placeholder is public, so it is as good as no secret.
if (!INTERNAL_SECRET || INTERNAL_SECRET === "change-me-to-a-random-string") {
  logger.fatal("SSE_INTERNAL_SECRET is required in standalone mode (and must not be the .env.example placeholder)");
  process.exit(1);
}

function verifyAuth(authHeader: string | undefined): boolean {
  const expected = Buffer.from(`Bearer ${INTERNAL_SECRET}`);
  const actual = Buffer.from(authHeader || "");
  if (actual.length !== expected.length) return false;
  return timingSafeEqual(actual, expected);
}

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url!, `http://localhost:${PORT}`);

  // GET /stream/[publicId] - SSE stream for clients
  const streamMatch = url.pathname.match(/^\/stream\/([^/]+)$/);
  if (streamMatch && req.method === "GET") {
    const publicId = streamMatch[1];

    const channel = await prisma.channel.findUnique({
      where: { publicId },
    });

    if (!channel || channel.type !== "sse" || !channel.enabled) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }

    const sseWriter = {
      write(chunk: string) {
        res.write(chunk);
      },
      close() {
        res.end();
      },
    };

    const forwarded = req.headers["x-forwarded-for"];
    const realIp = req.headers["x-real-ip"];
    const ip = clientIp(
      Array.isArray(forwarded) ? forwarded.join(",") : forwarded,
      Array.isArray(realIp) ? realIp[0] : realIp,
      req.socket.remoteAddress,
    );

    const result = addConnection(publicId, sseWriter, ip);
    if (!result.ok) {
      res.writeHead(429);
      res.end("Too many connections");
      return;
    }

    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });

    logger.info({ channelId: channel.id }, "SSE client connected");
    sseWriter.write(formatSseComment("connected"));

    const keepalive = setInterval(() => {
      try {
        sseWriter.write(formatSseComment("keepalive"));
      } catch {
        clearInterval(keepalive);
        removeConnection(publicId, sseWriter);
        sseWriter.close();
      }
    }, KEEPALIVE_INTERVAL_MS);

    req.on("close", () => {
      clearInterval(keepalive);
      removeConnection(publicId, sseWriter);
      logger.info({ channelId: channel.id }, "SSE client disconnected");
    });

    return;
  }

  // POST /publish/[publicId] - internal endpoint from Alphorn
  const publishMatch = url.pathname.match(/^\/publish\/([^/]+)$/);
  if (publishMatch && req.method === "POST") {
    if (!verifyAuth(req.headers.authorization)) {
      res.writeHead(401);
      res.end("Unauthorized");
      return;
    }

    const streamKey = decodeURIComponent(publishMatch[1]);
    let body = "";
    for await (const chunk of req) {
      body += chunk;
      if (body.length > MAX_BODY_BYTES) {
        res.writeHead(413);
        res.end("Payload too large");
        return;
      }
    }

    let payload: { notification: Notification; config: SseConfig };
    try {
      payload = JSON.parse(body);
    } catch {
      res.writeHead(400);
      res.end("Invalid JSON");
      return;
    }

    const event = formatSseEvent(payload.notification, payload.config);
    const sent = publish(streamKey, event);
    logger.info({ clientsSent: sent }, "SSE event published");

    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ sent }));
    return;
  }

  res.writeHead(404);
  res.end("Not found");
}

// An unhandled rejection (DB down, malformed publish payload) would crash the
// process and drop every connected client, so answer 500 instead.
const server = createServer((req, res) => {
  handle(req, res).catch((err) => {
    logger.error({ err }, "SSE request failed");
    Sentry.captureException(err);
    if (!res.headersSent) res.writeHead(500);
    res.end();
  });
});

server.listen(PORT, () => {
  logger.info({ port: PORT }, "SSE standalone server started");
});
