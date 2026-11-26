import * as Sentry from "@sentry/nextjs";
import { APP_VERSION } from "@/lib/version";
import { scrubBreadcrumb, scrubSpan } from "@/lib/sentry-scrub";

export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  if (process.env.SENTRY_DSN) {
    Sentry.init({
      dsn: process.env.SENTRY_DSN,
      // Unset = no tracing (Pulseward/GlitchTip drop transactions anyway).
      tracesSampleRate: process.env.SENTRY_TRACES_SAMPLE_RATE
        ? parseFloat(process.env.SENTRY_TRACES_SAMPLE_RATE)
        : undefined,
      environment: process.env.SENTRY_ENVIRONMENT || "production",
      release: APP_VERSION,
      // otel.mjs owns the tracer provider when OpenTelemetry is on (one provider per process).
      enableOpenTelemetrySetup: !process.env.OTEL_EXPORTER_OTLP_ENDPOINT,
      beforeBreadcrumb: scrubBreadcrumb,
      beforeSendSpan: scrubSpan,
    });
  }

  const { register: registerNode } = await import("./instrumentation.node");
  await registerNode();
}

export const onRequestError = Sentry.captureRequestError;
