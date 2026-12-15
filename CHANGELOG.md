# Changelog

All notable user-facing changes to Alphorn are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/). `pnpm release X.Y.Z` moves the `Unreleased` entries under the new version, and the GitHub release uses that section as its notes.

## [Unreleased]

### Added

- **Audit log for every project**: owners and admins see who changed what in their project and when, in a new Audit log tab in Settings. It records changes to webhooks, channels, project settings, members and invitations, and billing (including message packs and a suspended GitHub installation), each with the person, the time and the IP address, and never with channel credentials, keys or message content. You can filter by action and person and load older entries. Entries are kept for 365 days and then deleted.
- **Admin panel for the operator of an instance**: set `INSTANCE_ADMIN_EMAILS` to a comma-separated list of email addresses and the accounts with those addresses get an Admin area with an overview, projects and users. It replaces manual SQL for the Enterprise plan and the limit overrides, and shell access for resetting a second factor: set a plan or limit overrides (with Paddle configured), reset a user's second factor, sign them out everywhere or mark their email as verified (not for an address on the admin list). Admins need a second factor (passkey or authenticator app; a sign-in through the configured OIDC provider counts, as for the project two-factor policy) and a verified email address (verified by email, which needs SMTP, or by signing in with an OAuth or OIDC provider). List an address only once its account exists: a listed address cannot be registered with a password, only through an OAuth or OIDC provider, so nobody can claim it before its owner does. The area does not show message content or channel configuration. Every change to a project lands in that project's audit log as "Alphorn admin". A Reports page charts the whole instance over the last 30 days, 13 weeks or 12 months: registrations and total users, new projects, webhooks and channels, messages and deliveries, channel types, the busiest projects and, with Paddle configured, plans and subscription changes. Without the variable the area does not exist.
- **Admin panel: delivery failures and an operator log**: instance admins see, for the last 24 hours or 7 days, which channels of which projects fail most, per channel and per channel type, plus the deliveries stuck in the queue (no error texts or message contents). An Admin log lists every change an instance admin made (plan and limit changes, second-factor resets, sign-outs, email verification, locks) with who did it; it is kept for 365 days and is never visible to projects.
- **Instance admins can lock and unlock accounts**: a locked account is signed out everywhere and cannot sign in by any method (password, social or OIDC login, passkey, email link) until it is unlocked, also not after a password reset. Its projects, webhooks and API keys keep working; invite links and invitations it created do not work while it is locked. Admins cannot lock themselves or another instance admin.
- **Admin panel for hosted billing (only with Paddle configured)**: a manually set plan can have an end date, after which the project falls back to the free plan; lowering a plan or a limit override by hand, or a plan by expiry, disables webhooks and channels above the new limits, as a downgrade through Paddle does. The overview lists the projects that used 80 % or more of their message quota, and a Paddle events page lists the webhook events of the last 30 days with their processing errors.
- **System email without SMTP credentials**: `SMTP_USER` and `SMTP_PASS` are now optional (set both or neither). Without them, Alphorn sends verification, reset and invitation emails unauthenticated and uses TLS only if the server offers it, so a local mail catcher such as Mailpit or an internal relay works without a certificate. With credentials set, TLS stays required. The SMTP channel still requires credentials.
- **Choose the source of a webhook**: in the `Auto-detect` message format you can now pick the sender (for example GitHub, Stripe or Claude Code) instead of relying on detection. Use it when two senders look alike or detection picks the wrong one; payloads that are not from the chosen sender still use the generic detection. The default stays automatic detection.
- **Two channels that hand an alert to an AI agent**: `Claude Code Task` starts a Claude Code scheduled task with the alert as input, and `GitHub Issue` creates an issue, optionally assigned to GitHub Copilot. Alphorn sends each alert to these channels at most once: a failed, timed-out or rate-limited delivery is not retried, not even after a worker crash, because a second attempt could start a second agent run or a duplicate issue. A manual resend sends it again. Link them with a strict filter and treat alert text as untrusted input for the agent.
- **AI sources are recognized**: OpenAI API webhooks (batch, fine-tuning, eval, response, health and safety events), Claude Platform webhooks (sessions, deployments, vault credentials), Gemini API webhooks, Cursor Cloud Agents (Grok Build), Perplexity Monitors, Braintrust alerts and the hook payloads of Claude Code, Codex and Gemini CLI get a proper title, priority and tags in `auto` extract mode. A Claude Code hook of type `http` can post straight to a webhook URL; choose the agent as the webhook's source to have it named reliably.
- **A JSON array is accepted as a batch**: a webhook body that is an array of objects creates one notification per item (at most 20 per request), each with its own title, filters and deliveries, and each counting against the message quota (a batch that does not fit into what is left of it is rejected with `429`). The response then lists the ids as `messageIds`; a single object still answers with `messageId`. A declared JSON array used to be rejected with `400`, and one sent without a JSON content type (`curl -d`) used to be stored as text. If one item is invalid, the whole request is rejected.
- **Web3 sources are recognized**: Moralis Streams (EVM, Bitcoin and Solana), Tenderly alerts, Safe (multisig transactions, owner and threshold changes), thirdweb (Bridge, onramp and Engine v2), Coinbase CDP, Helius (Solana, enhanced and raw webhooks; each transaction of a delivery becomes a notification of its own) and BTCPay Server.

### Fixed

- **OpenAI and Perplexity webhooks are no longer shown as Stripe events**: both send an `object: "event"` envelope, which the Stripe detection claimed when no Stripe signature header was present. The same holds for any other service that uses this envelope.
- **Alchemy webhooks for Bitcoin, Dogecoin and Stellar are readable**: Address Activity on these networks came out with an empty amount and transaction; they now show direction, amount and address, and a reorged Bitcoin or Dogecoin transaction is marked with priority 4.
- **Delivery statistics of a deleted channel are no longer readable**: a project member who still had the link to a deleted channel could open its delivery counts and last error.

### Security

- **A member role is exactly owner, admin or member**: the organization API also accepted a combined role such as `owner,member`. With it an owner could get past the limit of free projects on a hosted instance, or delete their account and leave a shared project without an owner. Such values are now rejected.
- **Project names are limited to 100 characters on every path**: creating or renaming a project through the API directly accepted longer names than the settings page.

## [2.0.0] - 2026-12-13

### Before you upgrade

This release has changes that can break an existing setup. Check these first; details are in the sections below.

- **Node.js 24 is the minimum** if you run Alphorn outside Docker.
- **SMTP requires TLS**: implicit TLS on port 465, STARTTLS on every other port. A server without TLS (e.g. port 25, 2525 or a local test server on 1025) stops sending.
- **Microsoft 365 work accounts need the `email` and `xms_edov` ID-token claims** in your app registration for new sign-ups and account linking. Accounts that are already linked keep working.
- **Log lines use level names and ISO timestamps**: filters on the numeric `level` need to switch to `"info"`, `"error"` and so on.
- **`/api/health` no longer returns a `message` field** when the database is unreachable: the answer is `503` with `{"status": "error", "version": "..."}`. A monitor that matches the text `database unreachable` needs to check the status code or `status` instead.

### Added

- **Email when someone signs up with an address that already has an account**: the sign-up page still answers as for a new account, so it does not reveal which addresses are registered, but the account's owner now gets an email saying they already have an account, with links to sign in or reset the password (at most one per hour). Needs SMTP.
- **System emails leave a trace in the log**: every verification, password reset and invitation email the SMTP server accepts is logged with its Message-ID (no address), so a mail that never arrives can be looked up at the SMTP provider. A partly configured SMTP setup (some `SMTP_*` variables missing) now warns at startup instead of silently sending nothing; a Microsoft sign-in refused for an unverified email logs the reason.
- **Pulseward notifications are recognized**: webhooks from Pulseward (through its Alphorn channel or its generic webhook) get a proper title, message, priority and tags in `auto` extract mode.
- **Optional monitoring for self-hosters**: Sentry tracing (`SENTRY_TRACES_SAMPLE_RATE`), OpenTelemetry (`OTEL_EXPORTER_OTLP_ENDPOINT`), the Pulseward security SDK and uptime heartbeats for the delivery and retention sweeps. Everything is off unless configured, see `.env.example`.
- **Standalone SSE server ships in the Docker image**: run the image with `MODE=sse` to serve live SSE streams from a dedicated process. It listens on `SSE_PORT` (default 4000), accepts both `/stream/<id>` and `/api/stream/<id>` (so a load balancer can forward `/api/stream/*` unchanged) and has a `/health` endpoint. `pnpm sse-server` now builds and runs the same bundle.
- **Health check reports a stalled delivery queue**: `/api/health` now includes `deliveries: "ok" | "stalled"` (a delivery not picked up within 5 minutes). It stays 200 by default; `/api/health?deep=1` returns 503 when deliveries are stalled, so an uptime monitor can detect a worker process that is down. A worker that is running but stuck is not detected.
- **Optional egress proxy in docker-compose**: a ready-to-uncomment smokescreen service. Without `EGRESS_PROXY_URL`, channel URLs are fetched directly and can reach addresses inside your network.

### Changed

- **Node.js 24 is now the minimum**: the Docker image already runs on Node 24. If you run Alphorn outside Docker, upgrade to Node.js 24 or later before updating.
- **Production logs are readable**: each log line is still one JSON object, but `level` is now a name (`"info"`, `"error"`) instead of a number and `time` an ISO timestamp instead of epoch milliseconds. If you filter logs on the numeric level, switch to the names. For colored output pipe the logs through `pino-pretty`.
- **`/api/health` is safer for uptime monitors**: the database check times out after 2 s instead of hanging, and responses are never cached. The 503 answer no longer includes a `message` field.
- **Test messages show the real error**: when sending a test message to a channel fails, the dialog shows why instead of a generic error.
- **Faster dashboard**: the sidebar shows your projects and the Settings and Billing links immediately instead of popping them in after the page loads, and the Messages and webhook pages download less JavaScript. The project switcher also reflects renamed projects and newly added two-factor methods without a reload.
- **Pulseward policy settings apply in full** (with the security SDK configured): the per-rule actions (off, monitor, block) set in Pulseward's Policy page now take effect, as do its country allow lists, IP reputation lists (Tor, botnets, Spamhaus) and AI crawler blocking. What a rule on monitor would have blocked shows up in Pulseward.
- **Incoming tags are limited to 20 per message, 50 characters each**: tags from the JSON body, a tags template and the `X-Tags` header are trimmed, deduplicated and capped, like test messages from the UI.
- **Filters accept priorities 1 to 5 and at most 20 tags of 50 characters**: saving a filter outside these limits shows a validation error. Filters you already saved keep working.
- **Connecting GitHub asks for confirmation**: after installing the Alphorn GitHub App, or from the Connect button, you confirm which project the installation is connected to before anything is linked.
- **Startup warnings for weak configuration**: in production Alphorn logs a warning when `BETTER_AUTH_SECRET` is shorter than 32 characters, when `BETTER_AUTH_URL` is unset, or when `TRUSTED_PROXIES` is unset (client IPs are then taken from proxy headers as sent).
- **Less noise in error tracking**: wrong passwords and unknown accounts are logged at info level instead of creating warnings. A Pulseward key that the platform rejects is now logged as a warning.

### Fixed

- **Google Chat channels no longer hit "Too Many Requests"**: Google Chat accepts one message per second per space, so Alphorn now sends at most one message per second per Google Chat channel and queues the rest instead of failing and retrying them. Two Google Chat channels posting to the same space can still exceed the limit together.
- **Errors show their real reason**: saving webhooks and channels, resending deliveries, billing, project settings, members, invitations and profile changes now show the actual message (for example "Channel limit reached", "Invite link has expired", "User is already a member") instead of a generic "Failed to ..." toast. The channel Test button shows the provider's error (for example an invalid token).
- **The standalone worker exits with an error code after a fatal error**: a failed startup or an uncaught error now exits with code 1, so restart policies bring the worker back instead of it exiting 0 or running on in a broken state.
- **Worker errors outside the channel send are logged**: database errors while processing a delivery reached neither the logs nor Sentry before.
- **Far fewer duplicate delivery jobs from the recovery sweep**: with several worker instances or a queue backlog, the same deliveries were re-queued every minute, using up retry attempts without backoff. Each delivery is now re-queued by one instance, at most once per 15 minutes.
- **Resent deliveries no longer stay "Pending" forever** when queueing them failed: the sweep picks them up again (after 2 minutes when resent from Failed, otherwise within about 20).
- **Deliveries of a deleted project no longer retry and log errors.**
- **Webhook config cache recovers after a database restart**: if one reconnect attempt failed, cross-instance cache invalidation stayed off until the next restart. It now retries every 60 seconds.
- **Malformed JSON no longer causes server errors**: bodies with hidden NUL characters, broken Unicode escapes, out-of-range numbers or nesting deeper than 64 levels are cleaned up or rejected with 400 instead of failing with a 500. A body that had to be cleaned up is stored re-serialized, so integers above 2^53 in it are rounded.
- **Plain-text webhooks are forwarded as text again**: the Forward channel sent `{}` instead of the message text for non-JSON bodies, and the Webhook channel no longer sends an empty `payload: {}` for them.
- **Forward channel headers you configure always win** over headers from the sender, in any letter case.
- **Failure notifications no longer show "Message: null"** for messages without a title.
- **Correct version in error reports**: the worker and the SSE server in the Docker image report the image version to Sentry instead of "dev", and the "Error ID" on the error page can be searched in Sentry.
- **Errors during shutdown reach Sentry**: the worker (standalone, or embedded with `MODE=all` in the Docker image) and the SSE server wait briefly for queued reports before exiting, and the SSE server closes its connections cleanly.
- **Instance configuration problems (SSE server settings) and database errors raise operator alerts** instead of being logged like a provider failure.
- **Authentication library errors are logged with their details** instead of an empty object.
- **Signing in returns you to the exact page you asked for**, including filters and other URL parameters.
- **Connecting GitHub can no longer exceed the plan's webhook limit** when started twice at once, and no longer shows "webhook limit reached" when the limit was not the cause.
- **A retention override of -1 or 0 means unlimited** (hosted only): it previously deleted all messages of the project on the next retention sweep.

### Security

- Credentials in outgoing URLs (channel webhooks with tokens in the path or query) are stripped before they reach error reports and traces.
- **Clear message for blocked accounts**: a user blocked in Pulseward now sees "Sign-in is not allowed for this account" on the sign-in page instead of a misleading "Too many attempts". Social and OIDC sign-ins that fail (a blocked account, or sign-ups disabled) return to the sign-in page with that message instead of showing a bare error.
- **Pulseward account actions take effect** (with the security SDK configured): a blocked account is signed out on its next request and cannot sign in again with any method (password, passkey, social, OIDC), and "Require new sign-in" ends the account's current sessions once.
- **Webhook, channel and project actions are strictly scoped to your project**: every request argument is validated before use. A malformed request could previously remove the channel links of webhooks in other projects.
- **SMTP never sends credentials without TLS**: system mail and the SMTP channel always authenticate, so Alphorn now requires TLS for both (implicit on 465, STARTTLS on any other port). A plaintext-only server, including a local test mail server, fails until it offers STARTTLS or implicit TLS on 465. A self-signed certificate must be trusted by Node, e.g. via `NODE_EXTRA_CA_CERTS`.
- **Sentry no longer receives request bodies, headers, cookies, query strings or client IP addresses**: the Sentry SDK collects these by default, and with tracing on that could include webhook payloads and sign-in passwords. Collection is switched off and anything that still arrives is stripped. Invite, password-reset and OAuth tokens are also redacted from the request path in server error reports.
- **Outgoing requests to your channel URLs no longer carry Sentry trace headers** (environment, release, public key). With OpenTelemetry enabled, set `OTEL_PROPAGATORS=none` to stop `traceparent` headers as well.
- **Microsoft sign-in requires a verified email**: a Microsoft account can only sign up, or sign in to an existing account with the same email, when Microsoft vouches for its email address, so nobody can claim someone else's address through their own Microsoft tenant. Personal Microsoft accounts work as before. For work accounts (Microsoft 365) add the optional ID-token claims `email` and `xms_edov` to the app registration; without `xms_edov` those users see "email address is not verified". Accounts already linked to Microsoft keep working.
- **Password sign-in is limited per account**: within 10 minutes, at most 10 attempts for the same email from one IP address and 50 from all addresses together. Further attempts are refused for the rest of the window.
- **The project 2FA requirement covers cancelling invitations**: the check now uses the invitation's own project.
- **Connecting GitHub can no longer be started by another site**: the connection starts from a confirmation button instead of a link.
- **Templates cannot exhaust memory**: template output is capped while it is built (title 200, message 4,000 characters).
- **Fewer request headers are stored, forwarded and visible to templates**: session, JWT, signature, passphrase, client-IP and method-override headers, and Alphorn's own internal request headers, are no longer stored with messages or replayed by the Forward channel. Templates' `$headers` follows the same rules, so `{$headers.host}` now renders empty.
- **Deleted channels no longer keep their credentials**: deleting a channel erases its stored configuration while delivery history stays.
- **Webhook requests are no longer buffered before they reach the receiver**: incoming webhooks go straight to the receiver and its size limit, and other request bodies are cut off at 2 MB instead of 10 MB.
- **Stricter browser headers**: responses no longer name the framework, and camera, microphone and location access are turned off. Passkeys keep working.
- **Plan limits hold under parallel requests**: creating webhooks or channels in parallel can no longer exceed the plan's limit.
- **Checkout can no longer be linked to another project** (hosted only).
- **One-click installs encrypt channel credentials**: the Render, Coolify and Dokploy templates generate an `ENCRYPTION_KEY` for new installs. Back it up: losing it makes stored channel credentials unreadable. The Render database now accepts internal connections only.
- **Provider error text is no longer exported to tracing spans on retries.**
