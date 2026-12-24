# Review guide

Guidance for code review agents. Project conventions, architecture and commands are in [`AGENTS.md`](./AGENTS.md); treat its rules as review criteria and do not restate them here. This file says what to look for and how loud to be.

## Severity

- **High**: a real exploit or data-loss path with a concrete trigger: cross-project data access, auth or second-factor bypass, secret/PII leak, lost or duplicated deliveries, billing state corruption, a migration that drops data or fails on existing rows. Blocks merge.
- **Medium**: a correctness bug users will hit, a broken contract from AGENTS.md (channel error semantics, cache coherence, OpenAPI drift), missing tests for new business logic, missing `CHANGELOG.md` entry for a user-facing change.
- **Low**: edge cases with limited impact, inconsistent UX, log noise.
- **Info**: observations and rollout notes (e.g. "existing sessions become pending after deploy"). Not a request to change anything.

Every finding names the file and line, the trigger, and the consequence. If you can't name a trigger, it is not High.

## Always flag

### Authorization and tenancy
- A server action (`"use server"`) that does not start with an auth helper from `src/lib/auth/server.ts`, or uses a weaker one than the operation needs: mutations of project data require `requireAdminOrOwner()`, reads `requireOrgSession()`.
- `getSession()` / `getRawSession()` used for an access decision (skips the second-factor policy).
- A Prisma query on project data that is not scoped by the `orgId` from the auth helper, or trusts an `organizationId` / record id from the client. Includes `update`/`delete` by `id` alone and nested relations reached without an org filter.
- Reads of `Webhook` / `Channel` missing `deletedAt: null`.
- A cross-tenant (unscoped by `orgId`) query outside `src/lib/admin/`, or an import of `src/lib/admin/` from anywhere but `src/app/admin/` and `scripts/reset-second-factor.ts`. Admin pages and actions that do not start with `requireInstanceAdmin()`.
- A mutation of project data (webhooks, channels, settings, members, billing, admin changes) without a `recordAudit()` call, one that writes the row twice (action plus hook), or audit `metadata` holding config values, keys, tokens or payload data.
- Pages under `src/app/(dashboard)` that render admin-only controls or data after only `requireOrgSession()`.
- New public routes or changes to the public path list / matcher in `src/proxy.ts`.

### Authentication and second factor
- Changes in `src/lib/auth/` (`index.ts` hooks, `second-factor*.ts`, `two-factor-policy.ts`, `security-hooks.ts`): check that factor add/remove, backup codes and passkey routes still require recent re-auth, that SSO-only users can't be locked out or bypass the policy, and that failures fail closed. This area has had repeated High findings.
- Rate limits removed or loosened on password, re-auth, invite or sign-in paths. New sensitive actions without `enforceRateLimit()`.
- Client IP read from a raw header instead of `src/lib/http/client-ip.ts` (spoofable without `TRUSTED_PROXIES`).

### Inbound webhooks and ingest
- Secret comparisons not using `timingSafeEqual` on fixed-length digests; signature checks (GitHub HMAC, Paddle) moved after body parsing side effects or skipped when a header is missing.
- New ingest paths not going through `ingestWebhook()` (bypasses quota, loop detection, filters).
- Quota checked after expensive work, or work done for over-quota or disabled webhooks.
- User-controlled regex compiled with native `RegExp` instead of `re2js`; payload path walking without `resolvePath`.
- Fan-out loops (GitHub webhook) where one project's failure skips the rest or makes the sender retry already-delivered messages.

### Delivery and queue
- A channel `send()` that catches and returns success, or throws a plain error for a permanent failure (wasted retries) / `PermanentChannelError` for a transient one (lost message).
- Channels creating their own HTTP agent/dispatcher (bypasses the egress proxy) or calling `fetch` without a timeout.
- Changes to pg-boss options in `src/worker/index.ts` without matching thresholds in `src/worker/sweep.ts`, or vice versa.
- State kept in process memory or on disk that must be shared across instances (except the documented webhook cache and SSE registry).

### Data, secrets, migrations
- New credential fields stored without `encryptJson` or missing from `encryptExistingSecrets()`.
- Logging of secrets, tokens, raw payloads, email addresses or message bodies (see the AGENTS.md logging rule). Also `warn`/`error` used for expected events: they page via Sentry.
- Migrations: edits to an already-merged migration; `NOT NULL` columns without default/backfill on populated tables; dropped columns/tables still read by the previous release (rolling deploys run old and new code against the new schema); indexes or triggers in SQL that `schema.prisma` doesn't declare and the drift allow-list doesn't cover; changes to the `NOTIFY alphorn_cache_invalidate` triggers.
- Raw SQL (`$queryRaw`, `$executeRawUnsafe`) with string-built input.

### Billing (hosted only)
- Paddle webhook handling outside a transaction, without `claimPaddleEvent()`, or with a statement in that transaction that can fail and abort it.
- Plan limits or quotas enforced on self-hosted installs, or SaaS-only behavior not gated by `isHostedAlphorn()` / `isBillingEnabled()`.
- `PADDLE_*` vars added to `.env.example`.

### Contracts that break silently
- Public API status codes or routes changed without updating `public/openapi.json`.
- A channel without both `<name>.ts` (in `registry.ts`) and `<name>.meta.ts` (in `meta.ts`); server-only imports pulled into `.meta.ts` or client components.
- New env vars missing from `.env.example`, or a new integration that is not off by default when unconfigured.
- CSP or security headers weakened (`src/proxy.ts`, `next.config.ts`).
- Pulseward `mode` set to anything but `"monitor"` in code.

## Do not flag

- **SSRF / private-IP filtering in channel URLs**: handled by the smokescreen egress proxy (see AGENTS.md).
- Plaintext secrets when `ENCRYPTION_KEY` is unset: intentional for self-hosters.
- Unverified sign-ups when SMTP is not configured: intentional.
- API keys hashed with plain SHA-256 (no salt/KDF): intentional, keys are high-entropy random tokens.
- Missing tests for UI components or one-off scripts.
- Missing defensive `try/catch` or null checks inside validated boundaries; AGENTS.md asks for their absence.
- Formatting, import order, naming taste, or anything ESLint/TypeScript already enforces. CI runs both.
- Generated code in `src/generated/prisma`, `worker.mjs`, `otel.mjs`, and the Next.js tool-managed block in `AGENTS.md`.
- Refactor suggestions unrelated to the change under review.

## Also check

- User-facing change: entry under `## [Unreleased]` in `CHANGELOG.md`, written for users, no internals.
- UI text says "project", not "organization", and "Alphorn" with that capitalization.
- New dependencies: is there already one that does it (date-fns, Recharts, Base UI, Lucide, Sonner)? Radix, dayjs, moment, chart.js and similar are not allowed.
