#!/bin/sh
set -e

# Fall back to the public URL a PaaS injects, so one-click deploys need no
# manual BETTER_AUTH_URL. An explicit value (e.g. a custom domain) always wins.
if [ -z "$BETTER_AUTH_URL" ]; then
  if [ -n "$RENDER_EXTERNAL_URL" ]; then
    export BETTER_AUTH_URL="$RENDER_EXTERNAL_URL"
  elif [ -n "$RAILWAY_PUBLIC_DOMAIN" ]; then
    export BETTER_AUTH_URL="https://$RAILWAY_PUBLIC_DOMAIN"
  fi
fi

# Run database migrations (isolated Prisma CLI, see Dockerfile)
(cd /opt/prisma && node node_modules/prisma/build/index.js migrate deploy)

# OpenTelemetry: standard OTEL_* env vars, loaded only when an endpoint is set.
OTEL_IMPORT=""
if [ -n "$OTEL_EXPORTER_OTLP_ENDPOINT" ]; then
  OTEL_IMPORT="--import ./otel.mjs"
  case "${MODE:-all}" in
    web) otel_service=alphorn-web ;;
    worker) otel_service=alphorn-worker ;;
    sse) otel_service=alphorn-sse ;;
    *) otel_service=alphorn ;;
  esac
  export OTEL_SERVICE_NAME="${OTEL_SERVICE_NAME:-$otel_service}"
  # Prepended, so a service.version in OTEL_RESOURCE_ATTRIBUTES still wins.
  export OTEL_RESOURCE_ATTRIBUTES="service.version=${APP_VERSION:-dev}${OTEL_RESOURCE_ATTRIBUTES:+,$OTEL_RESOURCE_ATTRIBUTES}"
fi

# Start based on MODE
case "${MODE:-all}" in
  web)
    echo "Starting Alphorn (web only)..."
    exec node $OTEL_IMPORT server.js
    ;;
  worker)
    echo "Starting Alphorn (worker only)..."
    exec node $OTEL_IMPORT worker.mjs
    ;;
  sse)
    echo "Starting Alphorn (standalone SSE server)..."
    exec node $OTEL_IMPORT sse-server.mjs
    ;;
  all)
    echo "Starting Alphorn (web + worker)..."
    # Let instrumentation.node.ts stop the embedded worker gracefully on
    # SIGTERM instead of Next exiting mid-delivery.
    export NEXT_MANUAL_SIG_HANDLE=1
    exec node $OTEL_IMPORT server.js
    ;;
  *)
    # instrumentation.node.ts only embeds the worker for MODE=all, so a typo
    # would silently run web-only.
    echo "Unknown MODE '${MODE}': expected all, web, worker, or sse" >&2
    exit 1
    ;;
esac
