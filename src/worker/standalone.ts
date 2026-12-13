import * as Sentry from "@sentry/node";
import { logger } from "@/lib/logger";
import { configureEgressProxy } from "@/lib/http/egress";
import { APP_VERSION } from "@/lib/version";
import { sentryScrubOptions } from "@/lib/sentry-scrub";
import { startWorker } from "./index";
import { stopQueue } from "@/lib/queue";
import { startSecretEncryption } from "@/lib/crypto/encrypt-existing";

if (process.env.SENTRY_DSN) {
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    tracesSampleRate: process.env.SENTRY_TRACES_SAMPLE_RATE
      ? parseFloat(process.env.SENTRY_TRACES_SAMPLE_RATE)
      : undefined,
    environment: process.env.SENTRY_ENVIRONMENT || "production",
    release: APP_VERSION,
    // otel.mjs owns the tracer provider when OpenTelemetry is on (one provider per process).
    enableOpenTelemetrySetup: !process.env.OTEL_EXPORTER_OTLP_ENDPOINT,
    ...sentryScrubOptions,
  });
}

// Exit non-zero on a fatal error so an on-failure restart policy restarts the worker.
async function exitFatal(err: unknown, msg: string): Promise<never> {
  const error = err instanceof Error ? err : new Error(String(err));
  logger.fatal({ err: error, error: error.message }, msg);
  await Sentry.flush(2000).catch(() => {});
  process.exit(1);
}

process.on("uncaughtException", (err) => {
  void exitFatal(err, "Uncaught exception in worker");
});
process.on("unhandledRejection", (reason) => {
  void exitFatal(reason, "Unhandled promise rejection in worker");
});

configureEgressProxy();
startSecretEncryption();
logger.info({ component: "worker", mode: "standalone" }, "Starting Alphorn worker");
await startWorker().catch((err) => exitFatal(err, "Worker failed to start"));

async function shutdown() {
  // Finish in-flight deliveries; a hard exit leaves them PROCESSING until the
  // 10 min sweep re-sends them (possibly a duplicate).
  await stopQueue().catch((err) => logger.error({ err }, "Worker shutdown failed"));
  await Sentry.flush(2000).catch(() => {});
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
