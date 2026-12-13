import * as Sentry from "@sentry/nextjs";
import { APP_VERSION } from "@/lib/version";
import { sentryScrubOptions } from "@/lib/sentry-scrub";

function init(dsn: string, environment: string, tracesSampleRate: number | undefined) {
  Sentry.init({
    dsn,
    environment,
    tracesSampleRate,
    release: APP_VERSION,
    ...sentryScrubOptions,
    // The browser default propagates to its own origin only (our API), so keep it.
    tracePropagationTargets: undefined,
  });
}

if (process.env.NEXT_PUBLIC_SENTRY_DSN) {
  const rate = process.env.NEXT_PUBLIC_SENTRY_TRACES_SAMPLE_RATE;
  init(
    process.env.NEXT_PUBLIC_SENTRY_DSN,
    process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT || "production",
    rate ? parseFloat(rate) : undefined,
  );
} else {
  // Prebuilt image: DSN only known at runtime. ponytail: errors before the
  // fetch resolves are missed; inline the config into the HTML if that matters.
  fetch("/api/sentry-config")
    .then((res) => (res.ok ? res.json() : null))
    .then((cfg: { dsn: string | null; environment: string; tracesSampleRate: number | null } | null) => {
      if (cfg?.dsn) init(cfg.dsn, cfg.environment, cfg.tracesSampleRate ?? undefined);
    })
    .catch(() => {});
}

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
