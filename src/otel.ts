// OpenTelemetry bootstrap (standard SDK, standard OTEL_* env vars). Loaded before the app
// with `node --import ./otel.mjs`; docker-entrypoint.sh does that when
// OTEL_EXPORTER_OTLP_ENDPOINT is set. Bundled by `pnpm build:otel`.
//
// Endpoint, headers, service name, resource attributes, sampler, metric/log exporters all
// come from the env. The only code-level choices: URL scrubbing on spans, health checks
// left out of traces, host metrics on.
import { register } from "node:module";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { BatchSpanProcessor, type SpanProcessor } from "@opentelemetry/sdk-trace";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-proto";
import {
  getNodeAutoInstrumentations,
  getResourceDetectors,
} from "@opentelemetry/auto-instrumentations-node";
import { scrubOtelSpan } from "./lib/sentry-scrub";

// The default ("all") probes cloud metadata servers (GCP/AWS/Azure) on every start: slow,
// and warns everywhere else. Set OTEL_NODE_RESOURCE_DETECTORS to add them back.
process.env.OTEL_NODE_RESOURCE_DETECTORS ??= "env,host,os,process,container,serviceinstance";

// ESM loader hook: the standalone worker bundle imports pg / pg-boss as ES modules.
register("@opentelemetry/instrumentation/hook.mjs", import.meta.url);

// Channel URLs carry credentials (src/lib/sentry-scrub.ts). onEnding runs while the span
// is still writable, before any exporter sees it.
const scrubUrls: SpanProcessor = {
  onStart() {},
  onEnding: (span) => scrubOtelSpan(span),
  onEnd() {},
  forceFlush: async () => {},
  shutdown: async () => {},
};

const sdk = new NodeSDK({
  // ponytail: passing spanProcessors drops OTEL_TRACES_EXPORTER handling, so traces always
  // go out as OTLP http/protobuf (endpoint and headers still from OTEL_EXPORTER_OTLP_*).
  spanProcessors: [scrubUrls, new BatchSpanProcessor({ exporter: new OTLPTraceExporter() })],
  resourceDetectors: getResourceDetectors(),
  instrumentations: getNodeAutoInstrumentations({
    "@opentelemetry/instrumentation-host-metrics": { enabled: true },
    "@opentelemetry/instrumentation-http": {
      // Uptime monitors and container health checks poll this every few seconds.
      ignoreIncomingRequestHook: (req) => !!req.url?.startsWith("/api/health"),
    },
    // pg-boss polling/maintenance and the (untraced) health check query would otherwise each
    // show up as their own root trace every few seconds. DB spans inside requests/jobs stay.
    "@opentelemetry/instrumentation-pg": { requireParentSpan: true },
  }),
});

sdk.start();

// Pino logs now reach the OTLP endpoint (instrumentation-pino); src/lib/logger.ts skips Sentry
// Logs then, so each line is sent once. Sentry issues (captureException) are unaffected.
if (process.env.OTEL_LOGS_EXPORTER !== "none") {
  (globalThis as { __alphornOtelLogs?: boolean }).__alphornOtelLogs = true;
}

process.once("SIGTERM", () => {
  sdk.shutdown().catch(() => {});
});
