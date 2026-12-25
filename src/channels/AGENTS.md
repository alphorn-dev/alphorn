# Channels

Plugin registry, one entry per delivery channel. The root `AGENTS.md` applies too.

## Adding a channel

A new channel needs two files and two registrations:

- `<name>.ts` implements `ChannelHandler` (Zod config schema and `send()`), calls `registerChannel()`, and is imported in `index.ts`.
- `<name>.meta.ts` holds the client-safe metadata, without Node.js dependencies, and is added to the list in `meta.ts`.

`tests/unit/channel-registry.test.ts` fails when `index.ts` and `meta.ts` differ.

## Error contract

- `send()` throws on every failure, so pg-boss retries. Returning after a caught error marks a lost message as delivered.
- Throw `PermanentChannelError` (`errors.ts`) for permanent failures (invalid config, 4xx auth), which skips the retries. Plain errors count as transient.
- Use `fetchWithTimeout` (`fetch.ts`) for requests and `throwIfNotOk()` (`errors.ts`) for responses; it already sorts 4xx, 429 and 5xx into permanent and transient.
- A channel that starts work which cannot be undone (an agent run, an issue) sets `atMostOnce: true` and sends with `postAtMostOnce()` (`at-most-once.ts`), because a retry could start the work twice.

## Network

- Do not create custom HTTP agents or dispatchers: they bypass the egress proxy that `src/lib/http/egress.ts` installs as the global undici dispatcher.
- Do not add DNS resolution or RFC1918 filtering to `send()`: the egress proxy handles SSRF.

## Tests

Test a channel at the adapter boundary, not by mocking the SMTP or HTTP target inside units.
