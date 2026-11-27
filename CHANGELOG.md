# Changelog

All notable user-facing changes to Alphorn are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/). `pnpm release X.Y.Z` moves the `Unreleased` entries under the new version, and the GitHub release uses that section as its notes.

## [Unreleased]

### Added

- **Pulseward notifications are recognized**: webhooks from Pulseward (through its Alphorn channel or its generic webhook) get a proper title, message, priority and tags in `auto` extract mode.
- **Optional monitoring for self-hosters**: Sentry tracing (`SENTRY_TRACES_SAMPLE_RATE`), OpenTelemetry (`OTEL_EXPORTER_OTLP_ENDPOINT`), the Pulseward security SDK and uptime heartbeats for the delivery and retention sweeps. Everything is off unless configured, see `.env.example`.

### Changed

- **`/api/health` is safer for uptime monitors**: the database check times out after 2 s instead of hanging, and responses are never cached.
- **Test messages show the real error**: when sending a test message to a channel fails, the dialog shows why instead of a generic error.
- **Faster dashboard**: the sidebar shows your projects and the Settings and Billing links immediately instead of popping them in after the page loads, and the Messages and webhook pages download less JavaScript. The project switcher also reflects renamed projects and newly added two-factor methods without a reload.

### Security

- Credentials in outgoing URLs (channel webhooks with tokens in the path or query) are stripped before they reach error reports and traces.
- **Clear message for blocked accounts**: a user blocked in Pulseward now sees "Sign-in is not allowed for this account" on the sign-in page instead of a misleading "Too many attempts". Social and OIDC sign-ins that fail (a blocked account, or sign-ups disabled) return to the sign-in page with that message instead of showing a bare error.
- **Pulseward account actions take effect** (with the security SDK configured): a blocked account is signed out on its next request and cannot sign in again with any method (password, passkey, social, OIDC), and "Require new sign-in" ends the account's current sessions once.
