# Alphorn

Self-hostable notification router. Receives webhooks (generic, GitHub App, known sources), filters them with a rule DSL and delivers to 25 channels (Slack, Discord, Email, Telegram, etc.) via a Postgres-backed job queue. Hosted SaaS at app.alphorn.dev, AGPL for self-hosters.

## Stack

- Next.js 16 (App Router) · React 19 · TypeScript 6 strict · Tailwind 4 · Prisma 7 + PostgreSQL 18 · Node 24+ (CI and Docker image use 24)
- **UI**: shadcn/ui `base-nova` style, built on **Base UI (`@base-ui/react`), not Radix**. Do not add `@radix-ui/*` packages. Lucide icons only.
- **Auth**: Better Auth with organization, two-factor, passkey (`@better-auth/passkey`) and generic OAuth plugins. Social/OIDC providers are env-driven in `src/lib/auth/providers.ts`; sign-up gating (`DISABLE_SIGNUP`, first-user and invitation exceptions) in `src/lib/auth/signup.ts`. An "organization" is called a **project** in the UI.
- **Prisma client** is generated to `src/generated/prisma`: import `prisma` from `@/lib/db` (types from `@/generated/prisma/client`), **never from `@prisma/client`**.
- **Jobs**: pg-boss. Policy in `src/worker/index.ts` (5 retries, 30s backoff, 5min expiry, purge after 7d, drop unstarted after 14d). `src/worker/sweep.ts` re-enqueues stuck/undelivered deliveries; its thresholds are derived from those pg-boss timings, change both together.
- **Billing**: Paddle (`@paddle/paddle-node-sdk`), plans in `src/lib/billing/plans.ts`, Zod-validated env in `src/lib/billing/env.ts`.
- **Observability**: Pino + Sentry, optional OpenTelemetry (`src/otel.ts`, bundled to `otel.mjs`, loaded only when `OTEL_EXPORTER_OTLP_ENDPOINT` is set) and optional Pulseward security SDK (`src/lib/security.ts`, always `mode: "monitor"` in code; enforcement is switched on in Pulseward, never here).
- **Charts**: Recharts (do not add chart.js / visx / victory). **Dates**: date-fns v4 (do not add dayjs / moment / luxon). **Tables**: TanStack Table. **Email**: Nodemailer; SMTP is optional, without it users sign up unverified.

## Commands

Always `pnpm` (version pinned in `packageManager`, also in the `Dockerfile`), never npm or yarn.

- `pnpm dev` - web on :3000. With `MODE=all` (default) the worker runs embedded; `pnpm dev:worker` runs it standalone, `pnpm sse-server` the standalone SSE server.
- `pnpm lint && pnpm typecheck && pnpm test:unit && pnpm test:integration` - **run before reporting a change as done**; add `pnpm test:integration-db` when touching Prisma queries, pg-boss or migrations.
- `pnpm test:integration-db` needs `DATABASE_URL` pointing at a migrated DB whose name contains `test` or `integration` (setup refuses others); runs serially.
- `pnpm db:migrate --name <change>` - create + apply a migration in dev. Commit the migration folder with the `schema.prisma` change. If `main` gained migrations meanwhile, pull and re-run so yours sorts after them; never edit a merged migration.
- `pnpm db:deploy` - apply migrations only (CI, Docker entrypoint runs it on every start). **Never `pnpm db:push`** against shared or production DBs. `db:seed` has no seed configured.
- `pnpm build:worker` / `pnpm build:otel` - esbuild bundles to `worker.mjs` / `otel.mjs` (gitignored, built in the Dockerfile).
- `pnpm dlx shadcn@latest add <component>` - add a UI component to `src/components/ui/`.
- `pnpm reset-2fa` - admin script to clear a locked-out user's second factor. `pnpm release X.Y.Z` - cut a release (see Changelog below).

## Design Principles

- **Scalable**: multiple web and worker instances run behind a load balancer. All shared state lives in PostgreSQL or S3-compatible storage, never the local filesystem or process memory (caches must be invalidatable across instances, see `webhook-cache.ts`).
- **Self-hostable**: minimize external dependencies; only standard infra users can run themselves (Postgres, MinIO for S3). Every integration (SMTP, Sentry, OTel, Pulseward, Paddle, GitHub App, OAuth) must stay optional and off when unconfigured.
- **Hosted vs self-hosted**: `isHostedAlphorn()` (`src/lib/is-hosted.ts`, host header check) gates SaaS-only behavior. Billing, plan limits and per-plan retention only apply when hosted; self-hosted has no billing and keeps messages forever unless `MESSAGE_RETENTION_DAYS` is set. Audit log and operator log rows are the exception: deleted after a fixed 365 days on hosted and self-hosted alike (`src/worker/retention.ts`).

## Security boundaries handled outside the app

- **SSRF on outbound channel URLs** is handled by a [smokescreen](https://github.com/stripe/smokescreen) egress proxy at the infrastructure layer. The app does not (and should not) add DNS resolution / RFC1918 filtering in channel `send()`. Do not re-flag this in reviews.
- The proxy is wired via `EGRESS_PROXY_URL`, which installs a global undici dispatcher (`src/lib/http/egress.ts`). **Do not create custom HTTP agents/dispatchers in channels**: they would bypass the proxy.

## Architecture

- `src/proxy.ts` replaces `middleware.ts`: auth routing (public paths, matcher), the per-request CSP with nonce (not in `next.config.ts`), and the Pulseward guard on API routes and non-public pages. A Pulseward account block or "Require new sign-in" deletes the user's sessions via `signOutUser` in `src/lib/auth/security-hooks.ts`, which also checks every new session in `assertSignInAllowed`.
- `src/channels/`: plugin registry. Each channel is two files: `<name>.ts` implements `ChannelHandler` (Zod config schema + `send()`), registered in `registry.ts`; `<name>.meta.ts` holds client-safe metadata, registered in `meta.ts`. **A new channel needs both.**
- **Channel error contract**: `send()` must `throw` on failure so pg-boss retries; never swallow and return success. Throw `PermanentChannelError` (`src/channels/errors.ts`) for permanent failures (invalid config, 4xx auth) to skip retries; plain errors are transient. Use `throwIfNotOk()` for HTTP responses and `fetchWithTimeout` from `fetch.ts`.
- **Ingest path**: `src/app/n/[publicId]` (public receiver: API key check via SHA-256 + `timingSafeEqual`, loop/hop check) and `src/app/api/github/webhook` (HMAC-verified, fans out to every connected project) both go through `ingestWebhook()` in `src/lib/ingest.ts` (quota before body parse, extraction, filters, persist + enqueue). New ingest sources must reuse it.
- `src/lib/webhook-extract/`: per-webhook `extractMode`: `auto` (known-source formatters, one file per source in `sources/<name>.ts`, registered in order in `sources/index.ts`; add a case to `tests/unit/webhook-sources/registry.test.ts`), `template`, `none`.
- `src/lib/filter/`: filter DSL, Zod discriminated unions; regex via `re2js` (linear-time, no lookarounds/backreferences). Never use native `RegExp` on user-supplied patterns.
- `src/lib/webhook-cache.ts`: per-instance cache for the receiver hot path, kept coherent by Postgres triggers that `NOTIFY alphorn_cache_invalidate` (in migration SQL), 30s TTL fallback. Do not add a parallel invalidation mechanism.
- `public/openapi.json`: hand-written spec for the public API (`/n/{publicId}`, `/api/stream/{publicId}`). Changing a status code or public route requires updating it; `tests/unit/openapi.test.ts` fails on drift.
- **Runtime modes**: `MODE=all|web|worker|sse` (entrypoint rejects anything else). `src/lib/sse/` is an in-memory connection registry; for multiple web instances run `MODE=sse` or `pnpm sse-server` (`src/sse-server/`) with `SSE_MODE=standalone` and a shared `SSE_INTERNAL_SECRET`.
- `src/app/api/paddle/webhook`: signature-verified; idempotency via `claimPaddleEvent()` inside the caller's transaction (no statement in that transaction may be allowed to fail).

## Public URLs

Legal docs and marketing/docs content live on alphorn.dev, not in-repo; sign-in/sign-up link to `/terms` and `/privacy` there.

- `https://alphorn.dev` (marketing), `https://app.alphorn.dev` (hosted app), `https://docs.alphorn.dev` (user docs)
- `https://github.com/alphorn-dev/alphorn` (source, org `alphorn-dev`)
- `https://alphorn.dev/terms`, `/privacy`, `/dpa`, `/imprint`

## Conventions

- **Always use shadcn/ui components** from `@/components/ui/`. Tailwind utilities only (no CSS modules, no styled-components). Colors via the CSS variables in `src/app/globals.css` (primary teal, OKLCH hue 175; semantic `success` / `warning` / `info` / `destructive`), never hardcoded values; support `dark:` (next-themes).
- **Brand**: always "Alphorn" (never "ALPHORN", "AlpHorn", or lowercase in prose). See `docs/brand.md`.
- **Server Actions**: co-located `actions.ts` with `"use server"`. **Always start with the strictest auth helper** from `src/lib/auth/server.ts`: `requireAdminOrOwner()` for mutations of project data (webhooks, channels, settings, billing), `requireOrgSession()` for reads, `requireSession()` for user-only actions. Never use `getSession()` for access checks: `requireSession()` also enforces the second-factor policy.
- **Tenant scoping**: every query on project data filters by the `orgId` returned from the auth helper (`where: { id, organizationId: orgId }`), never by an id from the client alone. `Webhook` and `Channel` are soft-deleted: add `deletedAt: null` to reads. **Only exception**: the instance-admin queries in `src/lib/admin/` are deliberately unscoped (cross-tenant). They are imported only from `src/app/admin/` and `scripts/reset-second-factor.ts`, every admin page and action starts with `requireInstanceAdmin()`, and nowhere else may a query on project data skip the `orgId`.
- **Audit log**: every mutation of project data (webhooks, channels, settings, members, billing, admin changes) calls `recordAudit()` from `src/lib/audit.ts` after the change succeeded, exactly once per change. Never put channel config values, keys, tokens or payload data into `metadata`.
- **Operator log**: every instance-admin mutation in `src/lib/admin/mutations.ts` also writes one `AdminAction` row (who did what to which project or user): project changes via `recordAdminAction()` after the change, user-level actions (lock, 2FA reset, sign-out, verify email) via `userAction()` in the same transaction as the change. It is operator-only: read it only from `src/app/admin/`, never show it to tenants.
- **Rate limiting**: use `enforceRateLimit()` from `@/lib/rate-limit` (Postgres-backed, works across instances) for sensitive user actions. Client IP comes from `src/lib/http/client-ip.ts` (honors `TRUSTED_PROXIES`); do not read `x-forwarded-for` directly.
- **State**: React hooks + Next.js patterns. No Redux/Zustand. **Forms**: controlled inputs + Zod.
- **Toasts**: Sonner; for errors use `showError(err, fallback)` from `@/lib/toast-error`.
- **Date display**: helpers in `@/lib/format-date`. Do not call date-fns `format` directly in components.
- **Secrets at rest**: third-party credentials go through `encryptJson` / `decryptJson` from `@/lib/crypto/secrets` (AES-256-GCM, plaintext when `ENCRYPTION_KEY` is unset). New secret columns must also be added to `encryptExistingSecrets()` in `src/lib/crypto/encrypt-existing.ts`. API keys are stored only as SHA-256 hash + prefix (`src/lib/api-key.ts`).
- **Untrusted payload paths**: resolve dotted paths with `resolvePath` from `@/lib/safe-path` (blocks prototype keys). Do not hand-roll path walking.
- **Logging**: `logger` from `@/lib/logger` (use `.child({ component })`), never `console.*`. `warn`, `error` and `fatal` become Sentry issues, so log expected failures (bad input, auth failures, unreachable optional services) at `info`. **Never log secrets or PII**: no channel credentials, webhook/API keys, Paddle keys, SMTP passwords, session tokens, raw webhook payloads, email addresses or message bodies. Log ids (user, org, channel, public id).
- **Error handling**: validate strictly with Zod at I/O boundaries (receivers, server actions, channel config, env). Inside, trust the types; no defensive `try/catch` or null checks for impossible states.
- **Tests**: new business logic (filters, billing, channels, webhook routing, auth) needs tests; UI and one-off scripts do not. Unit tests (`tests/unit/`, co-located `__tests__/`) mock external I/O freely. Anything touching Prisma, pg-boss or route handlers is tested against a real DB in `tests/integration/db/`; do not mock Prisma. Test channels at the adapter boundary, not by mocking Paddle/SMTP/HTTP targets inside units.
- **i18n**: English-only. Do not introduce an i18n framework without discussion.
- **Env vars**: every new var goes into `.env.example` with a default or placeholder and a short comment (self-hosters' source of truth). **Exception**: hosted-only `PADDLE_*` vars stay out of it.
- **Changelog**: every user-facing change (feature, behavior change, fix, security, new env var) gets an entry under `## [Unreleased]` in `CHANGELOG.md` (`Added` / `Changed` / `Fixed` / `Security` / `Removed`) in the same change. Written for self-hosters: bold one-line summary, then what it means for them; no file names or internals. Refactors, tests and CI need none. `pnpm release` refuses to release without entries.
- **Migration drift**: CI runs `scripts/check-migration-drift.sh`. Anything Prisma can express (incl. GIN/trgm indexes via `ops: raw(...)`) must be declared in `schema.prisma`, or the next `migrate dev` drops it. Objects Prisma can't express (partial indexes) live only in migration SQL **and** in the script's allow-list. Triggers/functions need no allow-list entry.

## How to work
- **Think first.** State assumptions; if a request is ambiguous or something is unclear, ask instead of picking silently. Say so when a simpler approach exists.
- **Simplicity.** Minimum code that solves the problem: no features, abstractions, configurability or error handling for cases that weren't asked for or can't happen.
- **Surgical changes.** Every changed line traces to the request. Match the existing style; don't improve adjacent code, comments or formatting. Remove what your change made unused; mention unrelated dead code, don't delete it.
- **Verify.** Turn the task into a check (a bug fix starts with a failing test) and loop until it passes.
- No em dashes (U+2014): use a hyphen, comma, colon or parentheses. No filler or pleasantries.
- No git commands or commits unless explicitly asked. The user handles git.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
