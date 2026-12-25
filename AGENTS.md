# Alphorn

Self-hostable notification router: receives webhooks (generic, GitHub App, known sources), filters them with a rule DSL and delivers to channels (Slack, email, Telegram and others) through a Postgres-backed job queue. Runs as hosted SaaS and at self-hosters (AGPL), and holds their channel credentials and message payloads.

## Stack

- Next.js 16 (App Router), React 19, TypeScript 6 strict, Tailwind 4, Prisma 7 with PostgreSQL 18, Node 24+.
- **UI**: shadcn/ui `base-nova` style on **Base UI (`@base-ui/react`), not Radix**. Do not add `@radix-ui/*` packages. Lucide icons only.
- **Auth**: Better Auth. Its "organization" is called a **project** in the UI.
- **Prisma client**: import `prisma` from `@/lib/db` and types from `@/generated/prisma/client`, never from `@prisma/client`.
- **Libraries**: Recharts (no chart.js, visx, victory), date-fns v4 (no dayjs, moment, luxon), TanStack Table, Nodemailer, pg-boss, Paddle.

## Commands

Use `pnpm`, never npm or yarn. Its version is pinned in `packageManager` and in the `Dockerfile`; change both together.

- `pnpm lint && pnpm typecheck && pnpm test:unit && pnpm test:integration` - run before reporting a change as done. Add `pnpm test:integration-db` when touching Prisma queries, pg-boss or migrations.
- `pnpm vitest run --project unit path/to/file.test.ts` - a single test file.
- `pnpm test:integration-db` needs `DATABASE_URL` in `.env.test` (gitignored) or the environment; `.env` is not read. It must point at a migrated database whose name contains `test` or `integration`, because the tests truncate tables. Migrate it with `(set -a; . ./.env.test; pnpm db:deploy)`.
- `pnpm dev` - web on :3000 with the worker embedded (`MODE=all`). `pnpm dev:worker` and `pnpm sse-server` run those standalone.
- `pnpm db:migrate --name <change>` - every schema change is a migration. `pnpm db:deploy` only applies them; the Docker entrypoint runs it on every start. Never run `pnpm db:push` against shared or production databases. There is no seed.
- `pnpm dlx shadcn@latest add <component>` - add a UI component to `src/components/ui/`.
- `pnpm reset-2fa` - clear a locked-out user's second factor. `pnpm release` - cut a release: writes the notes, commits, tags and pushes (`--dry` only prints). Read `RELEASING.md` first.

## Design Principles

- **Scalable**: several web and worker instances run behind a load balancer. Shared state lives in PostgreSQL or S3-compatible storage, never on the local filesystem or in process memory. A cache must be invalidatable across instances, see `src/lib/webhook-cache.ts`.
- **Self-hostable**: depend only on infrastructure users can run themselves (Postgres, MinIO for S3). Every integration (SMTP, Sentry, OpenTelemetry, Pulseward, Paddle, GitHub App, OAuth) stays optional and off when unconfigured. Without SMTP, users sign up unverified.
- **Hosted vs self-hosted**: billing, plan limits and per-plan retention apply only when `isBillingEnabled()` (`src/lib/billing/paddle.ts`, a Paddle key is set). `isHostedAlphorn()` (`src/lib/is-hosted.ts`, host header) gates other SaaS-only UI such as the legal footer. Without billing, messages are kept forever unless `MESSAGE_RETENTION_DAYS` is set. Audit log and operator log rows are always deleted after 365 days (`src/worker/retention.ts`).

## Security boundaries handled outside the app

- **SSRF on outbound channel URLs** is handled by a [smokescreen](https://github.com/stripe/smokescreen) egress proxy at the infrastructure layer. Do not add DNS resolution or RFC1918 filtering in channel `send()`, and do not re-flag this in reviews.
- `EGRESS_PROXY_URL` installs the proxy as the global undici dispatcher (`src/lib/http/egress.ts`). Do not create custom HTTP agents or dispatchers: they would bypass it.
- **Pulseward** (`src/lib/security.ts`) always runs with `mode: "monitor"` in code. Enforcement is switched on in Pulseward, never here.

## Architecture

- `src/proxy.ts` replaces `middleware.ts`. It holds the public paths and matcher, the per-request CSP with nonce (not in `next.config.ts`) and the Pulseward guard. Its account blocks end sessions through `signOutUser` in `src/lib/auth/security-hooks.ts`; `assertSignInAllowed` there checks every new session.
- **Channel error contract** (`src/channels/`): `send()` must throw on failure so pg-boss retries. Never swallow an error and return success, that loses the message.
- **Ingest**: the public receiver `src/app/n/[publicId]` and `src/app/api/github/webhook` both go through `ingestWebhook()` in `src/lib/ingest.ts` (quota before body parsing, extraction, filters, persist and enqueue). New ingest sources must reuse it.
- **Filters** (`src/lib/filter/`): user-supplied patterns run through `re2js` (linear time, no lookarounds or backreferences), never native `RegExp`.
- **Webhook cache** (`src/lib/webhook-cache.ts`): kept coherent by Postgres triggers that `NOTIFY alphorn_cache_invalidate`, with a 30s TTL fallback. Do not add a second invalidation mechanism.
- **Jobs**: the thresholds in `src/worker/sweep.ts` are derived from the pg-boss retry and expiry options in `src/worker/index.ts`. Change both together.
- `public/openapi.json` is the hand-written spec of the public API (`/n/{publicId}`, `/api/stream/{publicId}`). Update it when a status code or public route changes; `tests/unit/openapi.test.ts` fails on drift.
- **SSE** (`src/lib/sse/`) is an in-memory registry, so several web instances need the standalone SSE server. See "Runtime modes" in `README.md`.
- `src/app/api/paddle/webhook`: idempotent through `claimPaddleEvent()` inside the caller's transaction. No statement in that transaction may be allowed to fail, because Postgres then aborts all of it.

## Public URLs

Legal, marketing and docs content lives outside this repo: `https://alphorn.dev` (marketing, `/terms`, `/privacy`, `/dpa`, `/imprint`), `https://docs.alphorn.dev` (user docs). The hosted app is `https://app.alphorn.dev`, the source `https://github.com/alphorn-dev/alphorn`.

## Conventions

- **UI**: use the components in `@/components/ui/` and Tailwind utilities (no CSS modules, no styled-components). Colors come from the CSS variables in `src/app/globals.css` (`primary`, `success`, `warning`, `info`, `destructive`), never hardcoded. Support `dark:`.
- **Brand**: always "Alphorn" in prose. Logo, colors and tone: `docs/brand.md`.
- **Server Actions**: co-located `actions.ts`. Start with the strictest helper from `src/lib/auth/server.ts`: `requireAdminOrOwner()` for mutations of project data (webhooks, channels, settings, billing), `requireOrgSession()` for reads, `requireSession()` for user-only actions. Never use `getSession()` for access checks: `requireSession()` also enforces the second-factor policy.
- **Tenant scoping**: every query on project data filters by the `orgId` from the auth helper (`where: { id, organizationId: orgId }`), never by an id from the client alone. `Webhook` and `Channel` are soft-deleted: add `deletedAt: null` to reads.
- **Instance admin, the only exception to tenant scoping**: the queries in `src/lib/admin/` are deliberately cross-tenant. Import them only from `src/app/admin/` and `scripts/reset-second-factor.ts`, and start every admin page and action with `requireInstanceAdmin()`.
- **Audit log**: every mutation of project data (webhooks, channels, settings, members, billing, admin changes) calls `recordAudit()` from `src/lib/audit.ts` exactly once, after the change succeeded. Never put channel config values, keys, tokens or payload data into `metadata`.
- **Rate limiting**: `enforceRateLimit()` from `@/lib/rate-limit` for sensitive user actions. Take the client IP from `src/lib/http/client-ip.ts` (honors `TRUSTED_PROXIES`), do not interpret `x-forwarded-for` yourself.
- **State and forms**: React hooks and Next.js patterns, no Redux or Zustand. Controlled inputs with Zod.
- **Toasts**: Sonner; for errors `showError(err, fallback)` from `@/lib/toast-error`.
- **Dates in components**: helpers from `@/lib/format-date`, not date-fns `format`.
- **Secrets at rest**: third-party credentials go through `encryptJson` / `decryptJson` from `@/lib/crypto/secrets` (plaintext when `ENCRYPTION_KEY` is unset). Add new secret columns to `encryptExistingSecrets()` in `src/lib/crypto/encrypt-existing.ts`. API keys are stored only as SHA-256 hash and prefix (`src/lib/api-key.ts`).
- **Untrusted payload paths**: `resolvePath` from `@/lib/safe-path`, which blocks prototype keys. Do not hand-roll path walking.
- **Logging**: `logger` from `@/lib/logger` (with `.child({ component })`), never `console.*`. `warn`, `error` and `fatal` become Sentry issues, so log expected failures (bad input, auth failures, unreachable optional services) at `info`.
- **Never log secrets or PII**: no channel credentials, webhook or API keys, Paddle keys, SMTP passwords, session tokens, raw webhook payloads, email addresses or message bodies. Log ids (user, org, channel, public id).
- **Error handling**: validate with Zod at I/O boundaries (receivers, server actions, channel config, env). Inside, trust the types: no defensive `try/catch` or null checks for impossible states.
- **Tests**: new business logic (filters, billing, channels, webhook routing, auth) needs tests; UI and one-off scripts do not. Unit tests may mock external I/O, including Prisma. Tests whose point is the database behaviour itself (queries, constraints, pg-boss) run against a real database in `tests/integration/db/`. Do not mock Paddle inside units either, test at the adapter boundary.
- **i18n**: English only. Do not add an i18n framework without discussion.
- **Env vars**: every new one goes into `.env.example` with a default or placeholder and a short comment, because self-hosters rely on it. Exception: hosted-only `PADDLE_*` vars stay out.
- **Changelog**: every user-facing change (feature, behavior, fix, security, new env var) gets an entry under `## [Unreleased]` in `CHANGELOG.md` (`Added`, `Changed`, `Fixed`, `Security`, `Removed`) in the same change. Write for self-hosters: a bold one-line summary, then what it means for them, no file names or internals. Refactors, tests and CI need none.

## Read before you change

- `prisma/schema.prisma` or a migration: `prisma/AGENTS.md` (ordering, drift check, cache triggers)
- Anything in `src/channels/`, or a new channel: `src/channels/AGENTS.md`
- Anything in `src/lib/admin/` or `src/app/admin/`: `src/lib/admin/AGENTS.md` (operator log)
- Payload extraction or a new webhook source: `src/lib/webhook-extract/AGENTS.md`

## How to work
- **Decide small things yourself.** Pick the sensible option for anything small and reversible, and list those decisions at the end. Ask first about database schema, auth, privacy, money, new dependencies and anything that cannot be undone. Say so when a simpler approach exists.
- **Simplicity.** Minimum code that solves the problem: no features, abstractions, configurability or error handling for cases that weren't asked for or can't happen.
- **Surgical changes.** Every changed line traces to the request. Match the existing style. Remove what your change made unused; list other problems you notice at the end and leave them alone.
- **Verify.** Turn the task into a check (a bug fix starts with a failing test) and loop until it passes. Test what you changed, then run the full check once at the end and report its result.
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
