import "./load-env";
import { readdirSync } from "node:fs";
import { Client } from "pg";
import { assertTestDatabase } from "./test-database";

// Runs once before any test file, so a wrong, unreachable or outdated database
// is one clear error instead of one failure per file.
export default async function checkDatabase() {
  const { url, name, host } = assertTestDatabase();
  const where = `"${name}" on ${host}`;
  const client = new Client({ connectionString: url, connectionTimeoutMillis: 5000 });
  await client.connect().catch((err: Error) => {
    throw new Error(`Cannot connect to database ${where}: ${err.message}`);
  });
  try {
    const { rows } = await client
      .query<{ migration_name: string; finished: boolean; rolled_back: boolean }>(
        `SELECT migration_name, finished_at IS NOT NULL AS finished, rolled_back_at IS NOT NULL AS rolled_back
         FROM _prisma_migrations`,
      )
      .catch(() => ({ rows: [] }));

    const failed = rows.find((r) => !r.finished && !r.rolled_back);
    if (failed) {
      throw new Error(
        `Migration "${failed.migration_name}" failed in database ${where}, so \`pnpm db:deploy\` cannot continue. ` +
          `Reset the test database (\`pnpm prisma migrate reset\` with the same DATABASE_URL) and run the tests again.`,
      );
    }
    const applied = new Set(rows.filter((r) => r.finished).map((r) => r.migration_name));
    const pending = readdirSync("prisma/migrations", { withFileTypes: true })
      .filter((d) => d.isDirectory() && !applied.has(d.name))
      .map((d) => d.name);
    if (pending.length > 0) {
      throw new Error(
        `Database ${where} is missing ${pending.length} migration(s), starting with "${pending.sort()[0]}". ` +
          `Run \`pnpm db:deploy\` with the same DATABASE_URL first.`,
      );
    }
  } finally {
    await client.end();
  }
}
