import { existsSync } from "node:fs";

// Import this first: the app reads these variables at import. Variables that are already set win (CI).
if (existsSync(".env.test")) process.loadEnvFile(".env.test");
process.env.BETTER_AUTH_URL ??= "http://localhost:3000";
