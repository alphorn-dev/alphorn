### Before you upgrade

Nothing needs to be reconfigured to start this version, but a few things behave differently. Check these first; details are in the sections below.

- **Back up the database**: the first start changes every stored message once (a few minutes with millions of messages) and deletes stored sign-in tokens of GitHub, Google, Microsoft and OIDC.
- **Let the first start finish**: with many stored messages, raise the health check timeout of your platform and don't restart the container while it migrates. If you run several containers (web, worker, SSE), start one first and the others when it is up: they give up after about 10 seconds of waiting. Incoming webhooks wait while the last step builds an index. If a migration was interrupted, the next start stops with `P3009` and the name of the migration. Run this once in the image with the same `DATABASE_URL`, then start again: `cd /opt/prisma && node node_modules/prisma/build/index.js migrate resolve --rolled-back <migration name>`.
- **Channels whose URL redirects now fail** instead of being shown as delivered: enter the final URL.
- **Very complex regex filters may no longer match**: check channels that use large repeats such as `.{0,500}`.
- **Message filters that matched on raw JSON may no longer match** for recognized senders, whose notifications no longer contain it: use a payload filter instead.
- **Pending email invitations stop working** if the person who sent them is no longer an owner or admin.
- **Mentions such as `@channel` in webhook text no longer notify anyone** in chat channels.

### Highlights
- **AI agent channels:** Send alerts to a Claude Code task or a GitHub issue (never retried automatically), using strict filters and treating alert text as untrusted.
- **Instance admin panel:** List existing accounts in `INSTANCE_ADMIN_EMAILS` to manage users and projects, view reports and spot delivery failures without manual SQL.
- **Project audit log:** Owners and admins can now see who changed what and when, under Settings.
- **More dependable delivery:** Alphorn now waits for rate-limited targets, clears backlogs promptly and keeps one slow channel from holding up all the others.

### Channels
- **Jira Service Management:** A new channel creates alerts there, which helps if you're moving away from Opsgenie.
- **Redirecting channel URLs:** Redirects that would lose your message now show as failed, so enter the final URL if a channel starts failing.
- **Email delivery:** Temporary rejections are retried, rejected recipients show as a failure and line breaks are kept.
- **Failure notifications:** Repeated failures are now grouped to avoid floods, and alerts about busy targets or stuck deliveries are no longer lost.
- **Fewer duplicate alerts:** Retries no longer open duplicate PagerDuty or Opsgenie alerts or repeat Matrix messages.
- **Empty notifications arrive:** Notifications with an empty body now get a short standard text so channels accept them.

### Webhooks and filters
- **More recognized senders:** Many AI and Web3 services, including OpenAI, Claude, Gemini, Moralis and Helius, now get clearer notifications.
- **Choose your source:** You can now pick a webhook's sender yourself when automatic detection gets it wrong.
- **Batch notifications:** Send up to 20 objects in one JSON array to create a separate notification for each.
- **Correct amounts and priorities:** Stripe and Paddle amounts in several currencies and the urgency of some monitoring alerts are now right.
- **More readable messages:** Form-encoded webhooks, GitLab jobs and several other sender events are now formatted properly.
- **Clearer filter errors:** Channel filters that could never match are now refused when you save them.

### Dashboard and account
- **Session control:** You can see and sign out your devices, and changing your password now signs out all other devices.
- **Project membership:** Duplicate memberships are merged during the update, so check your member list if you previously removed or demoted someone.
- **Leaving projects:** You can now leave any project you don't own from your profile.
- **Invitations and joining:** Joining through invitations works more smoothly, including projects that require two-factor sign-in.
- **Safer editing:** Switching projects or editing channels and filters no longer leads to the wrong project being renamed or changes being lost.
- **Clearer dashboard numbers:** The dashboard now shows the last 30 days, and its cards open the matching messages.

### Security
- **Safer chat messages:** Webhook text can no longer ping people or disguise links in chat channels, so review templates that relied on mentions.
- **Private payload data:** Recognized senders no longer pass raw payloads to channels, so switch any text filters that relied on them to payload filters.
- **Safer account access:** Email change links now require your signed-in session, and sign-in attempt limits last their full duration.
- **Old invitations revoked:** Invitations stop working once their sender is no longer an owner or admin.
- **Hidden channel credentials:** New delivery errors no longer reveal channel passwords or tokens.
- **Filter regex limits:** Complex patterns can no longer stall your server, but check channels using very large repeats because some may stop matching.

### Running Alphorn
- **Longer first start:** The database update can take a few minutes on instances with millions of messages.
- **Data cleanup:** Old expired data is now removed automatically, and you can set `MESSAGE_RETENTION_DAYS` on the worker to delete old messages too.
- **Better performance:** Large projects load faster, incoming webhooks compete less for database connections and each process uses fewer of them.
- **Simpler system email:** You can now use a local mail catcher or internal relay without SMTP credentials.
- **Standalone SSE server:** Large messages and connection counts now work correctly if `SSE_SERVER_URL` is also set on the web process and any custom `WEBHOOK_MAX_BODY_BYTES` matches on both servers.
- **Large deletions:** Very large projects and accounts can now be deleted, and an interrupted deletion can be resumed by starting it again.

_Summary written by AI from the changelog below._

<details>
<summary>Full changelog</summary>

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


</details>
