import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { timingSafeEqual } from "node:crypto";
import pino from "pino";
import * as Sentry from "@sentry/node";
import { prisma } from "../lib/db";
import {
  addConnection,
  removeConnection,
  publish,
  getConnectionCount,
} from "../lib/sse/connection-registry";
import { formatSseComment, formatSseEvent } from "../lib/sse/format";
import { getMaxBufferedBytes, getPublishBodyLimit } from "../lib/sse/limits";
import { clientIp } from "../lib/http/client-ip";
import type { Notification } from "../channels/types";
import type { SseConfig } from "../lib/sse/format";

export const logger = pino({
  level: process.env.LOG_LEVEL ?? "info",
  ...(process.env.NODE_ENV !== "production" && {
    transport: {
      target: "pino-pretty",
      options: { colorize: true, singleLine: true },
    },
  }),
});

const KEEPALIVE_INTERVAL_MS = 30_000;

// /stream/<id> when a proxy strips the prefix, /api/stream/<id> when it
// forwards the public path unchanged.
const STREAM_PATH = /^(?:\/api)?\/stream\/([^/]+)$/;

export function createSseServer(internalSecret: string): Server {
  function verifyAuth(authHeader: string | undefined): boolean {
    const expected = Buffer.from(`Bearer ${internalSecret}`);
    const actual = Buffer.from(authHeader || "");
    if (actual.length !== expected.length) return false;
    return timingSafeEqual(actual, expected);
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    res.setHeader("X-Content-Type-Options", "nosniff");
    const url = new URL(req.url!, "http://localhost");

    if (url.pathname === "/health" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "ok" }));
      return;
    }

    // GET /stream/[publicId] - SSE stream for clients
    const streamMatch = url.pathname.match(STREAM_PATH);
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

      // Disconnected during the lookup: "close" has already fired, so nothing
      // would ever remove the connection again.
      if (req.destroyed) return;

      const sseWriter = {
        write(chunk: string) {
          if (res.writableLength > getMaxBufferedBytes()) {
            logger.info({ channelId: channel.id }, "SSE client too slow, disconnecting");
            removeConnection(publicId, sseWriter);
            // Not res.end(): that would wait for the client to read the backlog.
            req.socket.destroy();
            return;
          }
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

    // GET /connections/[publicId] - internal endpoint for the dashboard
    const connectionsMatch = url.pathname.match(/^\/connections\/([^/]+)$/);
    if (connectionsMatch && req.method === "GET") {
      if (!verifyAuth(req.headers.authorization)) {
        res.writeHead(401);
        res.end("Unauthorized");
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ count: getConnectionCount(decodeURIComponent(connectionsMatch[1])) }));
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
      const maxBodyBytes = getPublishBodyLimit();
      const chunks: Buffer[] = [];
      let received = 0;
      for await (const chunk of req) {
        chunks.push(chunk);
        received += chunk.length;
        if (received > maxBodyBytes) {
          res.writeHead(413);
          res.end("Payload too large");
          return;
        }
      }

      let payload: { notification: Notification; config: SseConfig };
      try {
        payload = JSON.parse(Buffer.concat(chunks).toString());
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
  return createServer((req, res) => {
    handle(req, res).catch((err) => {
      logger.error({ err }, "SSE request failed");
      Sentry.captureException(err);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
}
