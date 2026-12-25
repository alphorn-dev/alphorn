/**
 * The database DATABASE_URL points at. Throws unless it is a dedicated test database:
 * the suite truncates its tables before every test.
 */
export function assertTestDatabase(): { url: string; name: string; host: string } {
  const url = process.env.DATABASE_URL ?? "";
  if (!url) {
    throw new Error("DATABASE_URL must be set for integration tests, in .env.test or the environment (the .env file is not read)");
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    // Not the original error: it carries the full URL, password included.
    throw new Error("DATABASE_URL is not a valid URL");
  }
  // Only the database name counts: a host, user or password containing "test" must not pass.
  const name = decodeURIComponent(parsed.pathname.slice(1));
  if (!/(test|integration)/i.test(name)) {
    throw new Error(
      `Refusing to run integration tests against database "${name}" - its name must contain "test" or "integration". ` +
        `Point DATABASE_URL at a dedicated test database.`,
    );
  }
  return { url, name, host: parsed.host };
}
