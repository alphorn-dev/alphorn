# Webhook extraction

Turns a webhook payload into title, message, priority and tags. The root `AGENTS.md` applies too.

- Each webhook has an `extractMode`: `auto` (known-source formatters), `template` (user-written templates) or `none` (generic heuristic).
- A new source is one file, `sources/<name>.ts`, registered in `sources/index.ts`. The first match wins, so a specific source goes before the one it overlaps with (Gitea also sends `X-GitHub-Event`).
- Add a case to `tests/unit/webhook-sources/registry.test.ts`: it catches ordering conflicts.
- Resolve dotted payload paths with `resolvePath` from `@/lib/safe-path`.
