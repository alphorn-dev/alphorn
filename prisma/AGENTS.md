# Schema and migrations

The root `AGENTS.md` applies too.

- `pnpm db:migrate --name <change>` creates and applies a migration in dev. The migration folder and the `schema.prisma` change belong in the same commit.
- If `main` gained migrations meanwhile, pull and re-run so yours sorts after them. Never edit a merged migration.
- **Drift**: CI runs `scripts/check-migration-drift.sh`.
  - Declare everything Prisma can express in `schema.prisma`, including GIN/trgm indexes via `ops: raw(...)`. Otherwise the next `migrate dev` drops it.
  - Objects Prisma cannot express (partial indexes) live only in migration SQL and in the `ALLOWED` list of that script. Triggers and functions need no entry.
- **Cache triggers**: triggers in the migration SQL `NOTIFY alphorn_cache_invalidate` to keep `src/lib/webhook-cache.ts` coherent across instances. Keep them working when you change the tables they watch.
