# Changelog

All notable user-facing changes to Alphorn are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/). `pnpm release X.Y.Z` moves the `Unreleased` entries under the new version, and the GitHub release uses that section as its notes.

## [Unreleased]

## [2.2.0] - 2026-12-27

### Added

- **Coolify is recognized**: notifications from Coolify's webhook channel now name the affected server, application, database or task and include the details, for example `coolify-main: High disk usage detected (81%)` instead of only "High disk usage detected". This applies to webhooks with the `Auto-detect` message format.

### Changed

- **Notifications say what is affected**: several recognized senders left out the server, project or reason although they send it. If you filter on the title, message or priority of these senders, check your filters.
  - Alertmanager: the instance, namespace and pod of each alert.
  - AWS CloudWatch: the alarm description, the metric and the affected resource.
  - Azure Monitor: the measured value and the threshold.
  - Sentry: the project, at the start of the title.
  - GitHub: commit statuses and workflow jobs show their name, result and link, and failed ones get priority 4.
  - Gitea and Forgejo: pull request reviews show the pull request and the verdict.
  - Jenkins: the project of multibranch and folder jobs.
  - PagerDuty: notes and status updates show the incident, the text and the link.
  - Opsgenie: the entity, the source and the text of a note.
  - Stripe: the reason of a failed payment, and whether an event comes from test mode.
  - Shopify: the shop.

### Fixed

- **Stripe refunds showed the wrong amount**: a partial refund was reported with the full amount of the charge. It now reads, for example, `Refunded: €5.00 of €100.00`.
- **Alertmanager counted resolved alerts as firing**: a group that is still firing now counts only its firing alerts and marks the others as resolved.
- **Shopify cancellations without a reason** no longer contain an empty `Reason:` line.

## [2.1.0] - 2026-12-25

### Before you upgrade

Nothing needs to be reconfigured to start this version, but a few things behave differently. Check these first; details are in the sections below.

- **Back up the database**: the first start changes every stored message once (a few minutes with millions of messages) and deletes stored sign-in tokens of GitHub, Google, Microsoft and OIDC.
- **Let the first start finish**: with many stored messages, raise the health check timeout of your platform and don't restart the container while it migrates. If you run several containers (web, worker, SSE), start one first and the others when it is up: they give up after about 10 seconds of waiting. Incoming webhooks wait while the last step builds an index. If a migration was interrupted, the next start stops with `P3009` and the name of the migration. Run this once in the image with the same `DATABASE_URL`, then start again: `cd /opt/prisma && node node_modules/prisma/build/index.js migrate resolve --rolled-back <migration name>`.
- **Channels whose URL redirects now fail** instead of being shown as delivered: enter the final URL.
- **Very complex regex filters may no longer match**: check channels that use large repeats such as `.{0,500}`.
- **Message filters that matched on raw JSON may no longer match** for recognized senders, whose notifications no longer contain it: use a payload filter instead.
- **Pending email invitations stop working** if the person who sent them is no longer an owner or admin.
- **Mentions such as `@channel` in webhook text no longer notify anyone** in chat channels.

### Added

- **Jira Service Management channel**: creates alerts in Jira Service Management, for teams that move from Opsgenie, which Atlassian ends on December 15, 2027. It needs the key of an API integration in your team's Operations settings. The Opsgenie channel stays.
- **See and end your sessions**: Profile > Security lists the devices signed in to your account and signs out one or all others.
- **Leave a project**: Profile > Account lists your projects, and you can leave those you don't own.
- **Delete old messages on self-hosted instances**: set `MESSAGE_RETENTION_DAYS` on the worker to delete messages and their deliveries after that many days. Without it messages are kept forever, as before.
- **Message quota warnings** (hosted only): owners and admins get an email when their project has used 80 % and 100 % of its message quota. It is sent by the worker, which needs the `SMTP_*` variables.
- **Confirmation after connecting GitHub**: the new webhook's page says that GitHub is connected and what is still missing.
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

### Changed

- **Changing your password signs you out on all other devices**, as resetting it already did.
- **The dashboard counts the last 30 days** instead of all time, and its cards open the matching messages.
- **Large message lists stop counting at 10,000**: they show "10,000+" and page up to there. Use the date filter to reach older messages. The tag filter offers the 200 most used tags of the last 30 days.
- **Pages with deliveries in progress refresh less often**: every 5 seconds for the first minute, then every 30 seconds, and not at all in a background tab.
- **Expired data is cleaned up automatically, also on self-hosted instances**: an hourly job deletes sessions 7 days and invite links 90 days after they expire, hourly usage counters after 400 days, and deleted webhooks and channels after 400 days once they have no messages or deliveries left. Messages are not affected: self-hosted instances keep them forever unless you set `MESSAGE_RETENTION_DAYS`.
- **The database is migrated in batches on the first start**: every stored message gets its project id, so an instance with millions of messages takes a few minutes to start once. In a rolling upgrade, instances of the previous version keep working meanwhile; only new messages wait while the last step builds an index.
- **Failure notifications are grouped**: the first failed delivery of a channel alerts at once, further failures of that channel are combined into at most one notification per 15 minutes, with their number. An outage no longer floods the notification channel.
- **The channel that receives failure notifications can't be deleted or disabled** until you choose another one or "None" in the project settings. Before, the notifications silently stopped.
- **Notifications with an empty body now arrive**: most channels refused the blank text, so a short standard text is sent instead.
- **Channel filters that can never match are refused when you save them**, for example "priority greater than 5" or a "between" with the higher value first. Saved filters keep working; if one is affected, the next save of that webhook asks you to correct it.
- **Metrics count deliveries correctly**: stale deliveries count as failed, the delivery rate covers only finished deliveries of the selected period, and average retries no longer counts the first attempt. Charts are labelled as UTC days.
- **More detail for known senders**: GitHub check runs, GitLab confidential issues and comments, Sentry comments and installations, Sonarr/Radarr rename and delete events, Shopify customers (ID only) and Supabase rows without an id (column names only).
- **Channel tests are limited to 20, and resends to 60, per minute and project.**

### Fixed

- **OpenAI and Perplexity webhooks are no longer shown as Stripe events**: both send an `object: "event"` envelope, which the Stripe detection claimed when no Stripe signature header was present. The same holds for any other service that uses this envelope.
- **Alchemy webhooks for Bitcoin, Dogecoin and Stellar are readable**: Address Activity on these networks came out with an empty amount and transaction; they now show direction, amount and address, and a reorged Bitcoin or Dogecoin transaction is marked with priority 4.
- **Delivery statistics of a deleted channel are no longer readable**: a project member who still had the link to a deleted channel could open its delivery counts and last error.
- **Notifications are no longer lost when a channel URL redirects**: on a 301 or 302 redirect (303 for any method) the message was dropped, but the delivery was shown as delivered. Such deliveries now fail with a message asking for the final URL. If a channel starts failing after the update, enter its final URL (for example `https://` instead of `http://`, or with the trailing slash). Redirects that keep the message (307, 308, and 301/302 for channels that send `PUT`) still work.
- **Email channels retry temporary rejections**: greylisting and other temporary (4xx) answers of a mail server were treated as final, and the email was never sent.
- **A payload with a field named `toString` no longer fails**: a payload filter on such an object answered with a 500 error, and the message was lost.
- **Line breaks are kept in Email and Matrix messages**: multi-line notifications were shown as one long line.
- **A backlog of deliveries is worked off at once**: after each delivery a worker slot could wait up to 30 seconds although more were queued, so a burst or the queue left after a downtime took many minutes.
- **Channel send limits no longer delay traffic that stays below them**: under steady traffic to Slack, Telegram, Discord or Google Chat the limit's window never ended, and deliveries waited up to a minute without need.
- **GitLab job events are readable**: they show the job, its status, branch, stage, failure reason and link; a failed job gets priority 4 unless it is allowed to fail.
- **The Webhooks page stays fast with many messages**: it counted the messages of every project on the instance to show those of one.
- **Editing a webhook's channels twice in a row keeps the first change**: the card still showed the old channels after saving, and a second save restored them.
- **Settings follow the project switcher**: after switching projects on the Settings page the form still held the previous project's name, and saving renamed the wrong project.
- **A person is a member of a project only once**: someone already in a project could join it again through an email invitation, and removing them once left their access. Existing duplicates are merged when you upgrade, keeping the highest role (owner, then admin, then member). Check your member list if you removed or demoted someone who still had access.
- **An invite link is not used up by a member who opens it**: it stays valid for the person it was meant for.
- **Hosted billing (only with Paddle configured)**: one person can now pay for several projects; the second one was charged but not activated. A subscription cancelled with immediate effect ends at once and no longer blocks a new one. After a failed payment, the Billing page asks for a new payment method instead of offering an upgrade that did nothing. Message packs bought right at a renewal are kept, and a paused subscription can no longer buy one. A cancellation of another subscription no longer touches a manually set enterprise plan, and instance admins can set a plan again once a Paddle subscription has ended. The Paddle API key now also needs the `customer.read` and `customer.write` permissions.
- **Messages, dashboard and metrics stay fast in large projects**: they read the newest messages from an index instead of sorting the whole history, and one metrics page no longer takes all database connections from incoming webhooks.
- **Fewer database connections per process**: about 17 instead of 22 with the default `DATABASE_POOL_SIZE`.
- **One slow or hanging target no longer holds up all other channels**: a single channel uses at most a quarter of a worker's delivery slots (`WORKER_CONCURRENCY`, 5 of 20 by default).
- **Rate-limited targets no longer use up retries**: when a target answers "429 Too Many Requests", Alphorn waits as long as its `Retry-After` asks (or backs off) and sends again, for up to 24 hours. Channels that hand an alert to an AI agent are still never retried.
- **Large bursts to Slack, Discord, Telegram and Google Chat cause far less database load**: a delivery over the channel's rate limit is queued once for its send time instead of being retried every minute. If the backlog is too long to send within 24 hours, the delivery fails with a clear error.
- **Waiting deliveries are no longer reported as "never picked up by a worker"**, and old errors are cleared once a delivery succeeds.
- **A binary error response from a target no longer causes about 130 retries in 24 hours.**
- **Very large projects and accounts can be deleted**: messages are removed in small batches first, so the deletion no longer runs into a time limit and rolls back. If it is interrupted, start it again and it continues.
- **SSE clients that stop reading no longer use up server memory**: a client that falls more than 4 MB behind (4 times `WEBHOOK_MAX_BODY_BYTES` if you raised it) is disconnected and can reconnect.
- **The standalone SSE server no longer locks a stream with "Too many connections"**: clients that disconnected while the stream was being opened were counted forever.
- **The standalone SSE server delivers large notifications correctly**: payloads close to the 1 MB webhook limit were rejected, and non-ASCII characters in large payloads could be garbled. If you changed `WEBHOOK_MAX_BODY_BYTES`, set the same value on the SSE server.
- **Failure notifications are no longer lost when their target is busy or briefly down**, and deliveries that expire or get stuck now trigger one too, for example after a longer worker downtime.
- **Resending a delivery can no longer send it twice** when the worker or another resend picks it up at the same moment. Deliveries of deleted channels can't be resent.
- **Retries no longer open duplicate PagerDuty or Opsgenie alerts or repeat Matrix messages**, also when a manual resend is retried. Separate notifications and manual resends still arrive separately.
- **A queue error no longer creates duplicate messages**: a stored message is confirmed to the sender and delivered later by the worker.
- **Email deliveries fail visibly when the mail server rejects some of the recipients**: they were shown as delivered.
- **SSE channels work with the egress proxy and the standalone SSE server together**: publishing to `SSE_SERVER_URL` no longer goes through `EGRESS_PROXY_URL`, which refuses internal addresses. Channel URLs entered by users still go through the proxy.
- **The connection count of SSE channels is correct with a standalone SSE server.** Set `SSE_SERVER_URL` on the web process as well to see it; without it no count is shown.
- **Vonage SMS with emoji or non-Latin text arrives readable.** Messages are cut at 1,600 characters, and an SMS of which only some parts were accepted is shown as failed and not sent again.
- **Smaller channel fixes**: Discord webhook URLs from `discordapp.com`, Canary and PTB are accepted, long non-ASCII ntfy messages are shortened instead of arriving as a file, long Teams titles wrap, a trailing comma in SendGrid's recipients is ignored, and texts are no longer cut in the middle of an emoji.
- **Form-encoded webhooks are understood**: GitHub webhooks with the form content type and older Slack integrations are formatted like JSON ones.
- **Wrong amounts and priorities corrected**: Stripe and Paddle amounts in currencies such as HUF, ISK, UGX, IDR and COP were 100 times too high. Resolved Sentry issues and Statuspage postmortems no longer arrive as urgent, and Alertmanager and Grafana groups get the priority of the most severe alert still firing.
- **Amazon SNS raw message delivery uses your own title and message.**
- **Non-ASCII `X-Title` and `X-Tags` headers are readable**, and templates can use names with a hyphen, such as `{$headers.x-github-event}`.
- **Certain unusual payloads no longer cause a server error**: very large lists, deeply nested duplicate keys and a malformed priority filter.
- **Joining a project that requires two-factor authentication no longer shows "Failed to join"**: you join and are led to your profile to set it up. If all your projects require it, Alphorn says so instead of showing empty pages.
- **Signing up from an invitation leads back to it after you verify your email.** People invited by email no longer get an extra project of their own.
- **Creating an invite link works over plain HTTP**: the link is shown for copying by hand. Expired invitations are marked as expired.
- **Two ownership transfers at the same time no longer leave two owners**, and parallel requests can no longer re-enable more webhooks or channels than the plan allows.
- **The free-project limit also applies to transferred projects and projects created in parallel** (hosted only).
- **Message filters are reliable**: priority "Min", tags with commas, disabled webhooks and fast typing in the search box work. Invalid links and page numbers past the end show the list instead of an error or an empty page.
- **Times use your timezone** throughout the dashboard, and the message date filters say that they use UTC.
- **Editing channels and filters no longer loses input**: typing a header name can't remove another header, a tag typed without Enter is kept, and the filter test reports invalid JSON.
- **Various dashboard fixes**: "Assign to Copilot" shows its real default (off), the mobile sidebar closes after tapping a link, the send dialog shows why a message was refused, the cURL example works with an API key, two-factor sign-in returns to the page you were heading to, and the profile name is no longer empty after a reload.

### Security

- **A requested email change ends with the session that requested it**: the link in the email worked for up to an hour without being signed in, even after you had changed the password and signed out all other devices, so someone who knew the old password could still take over the account. The link now needs a signed-in session of the same account, and it stops working when the session that requested it is signed out.
- **A member role is exactly owner, admin or member**: the organization API also accepted a combined role such as `owner,member`. With it an owner could get past the limit of free projects on a hosted instance, or delete their account and leave a shared project without an owner. Such values are now rejected.
- **Project names are limited to 100 characters on every path**: creating or renaming a project through the API directly accepted longer names than the settings page.
- **Complex filter regexes can no longer stall the server**: one filter could block an instance for minutes. Filter regexes now have a complexity limit, per regex and per filter, and saving one above it shows a clear error (use `.*` instead of a large repeat such as `.{0,500}`). Regexes on payload fields look at the first 4,000 characters of the value. Filters you already saved keep working, on a shorter part of the text if they are above the limit, but extremely large ones (for example several `{0,1000}` repeats) no longer match: check channels that use such patterns.
- **Notifications from known senders no longer contain the raw payload**: when a recognized event had no detail text (for example a new Shopify customer or a Supabase row without an `id`), up to 4000 characters of the JSON body went to your channels, including email addresses, phone numbers and row values. They now show the title and "No further details.". Unrecognized payloads and templates still fall back to the JSON. A channel filter that matched on that JSON in the message text needs to become a payload filter.
- **Invitations stop working when their sender loses access**: an email invitation is refused once the person who sent it is no longer an owner or admin of the project, as invite links already were. A removed admin could get back in through an invitation they had sent earlier. With `DISABLE_SIGNUP=true` such an invitation no longer allows creating an account either. Invitations from people who have left or been demoted must be sent again.
- **Sign-in limits hold for their full 10 minutes**: the counters behind the password sign-in limits per account, and behind the limit of one "you already have an account" email per hour, could be deleted after about a minute, which allowed far more attempts than intended.
- **Hosted billing: a checkout is tied to the Paddle customer of the signed-in user**: completing it with someone else's email address could link that person's Paddle customer, and with it their billing portal, to another project. If a customer pays for several projects, only that person can open the portal; other admins can still cancel their own project's subscription.
- **Channel credentials no longer appear in delivery errors**: a password in a channel URL, a token with a pasted line break, or a target that echoes the request could put credentials into the error text that all project members and the failure notification channel see. Errors already stored are not changed. Channel URLs containing `user:password@` are refused when saving (they never worked); use a header instead where the channel supports it.
- **Text from a webhook can no longer ping people or disguise links in chat channels**: `@channel`, `@here`, `@all` and user mentions no longer notify anyone in Slack, Mattermost, Rocket.Chat and Zulip, and links with a label are shown as "label (url)" there and in Discord and Microsoft Teams. Google Chat shows HTML as plain text. If you used a mention in a message template to alert people, use the chat's own notification settings instead.
- **A project's two-factor requirement also covers requests that name another project in the URL**: until now such a request could still act on the project a session had open when the requirement was switched on.
- **Invitation emails are rate limited**: at most 30 per hour and person and 60 per hour and project, including resends, so an account cannot use your mail server for spam. User names are limited to 100 characters.
- **Sign-in tokens from GitHub, Google, Microsoft and OIDC are no longer stored**: Alphorn does not access your account at the provider, so it does not need them. Tokens stored by earlier versions are deleted from the database at the first start. Nobody has to sign in again. With your own OIDC provider, signing out of Alphorn no longer passes it an ID token, so a provider logout may ask for confirmation.
- **GitHub and Google accounts link to an existing account only with a verified email address.** Accounts that are already linked keep working.
- **Changing your email no longer reveals whether another address has an account.**
- **Encrypted values with a shortened authentication tag are rejected.** Existing data is not affected.
- **The Docker image installs its migration tool from a lockfile** and pins its base image, and images are published only after all checks pass.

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
