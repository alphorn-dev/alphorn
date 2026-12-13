import * as Sentry from "@sentry/node";
import { sentryScrubOptions } from "../lib/sentry-scrub";
import { APP_VERSION } from "../lib/version";
import { createSseServer, logger } from "./server";

if (process.env.SENTRY_DSN) {
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    environment: process.env.SENTRY_ENVIRONMENT || "production",
    release: APP_VERSION,
    ...sentryScrubOptions,
  });
}

const PORT = parseInt(process.env.SSE_PORT || "4000", 10);
const INTERNAL_SECRET = process.env.SSE_INTERNAL_SECRET;

// The .env.example placeholder is public, so it is as good as no secret.
if (!INTERNAL_SECRET || INTERNAL_SECRET === "change-me-to-a-random-string") {
  logger.fatal("SSE_INTERNAL_SECRET is required in standalone mode (and must not be the .env.example placeholder)");
  process.exit(1);
}

async function exitAfterFlush(code: number): Promise<never> {
  await Sentry.flush(2000).catch(() => {});
  process.exit(code);
}

process.on("uncaughtException", (err) => {
  logger.fatal({ err }, "Uncaught exception in SSE server");
  void exitAfterFlush(1);
});
process.on("unhandledRejection", (reason) => {
  logger.fatal({ err: reason }, "Unhandled promise rejection in SSE server");
  void exitAfterFlush(1);
});

const server = createSseServer(INTERNAL_SECRET);

function shutdown() {
  logger.info("SSE server shutting down");
  server.close();
  // Open streams never end on their own; clients reconnect to another instance.
  server.closeAllConnections();
  void exitAfterFlush(0);
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

server.listen(PORT, () => {
  logger.info({ port: PORT }, "SSE standalone server started");
});
