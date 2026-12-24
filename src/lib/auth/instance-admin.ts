import { logger } from "../logger";

const EMAIL = /^[^\s@,]+@[^\s@,]+$/;
let reportedInvalid = false;

/**
 * Addresses from INSTANCE_ADMIN_EMAILS (comma-separated, lowercased). Fails closed: unset,
 * empty or any malformed entry means nobody is an instance admin.
 */
export function instanceAdminEmails(): Set<string> {
  const emails = (process.env.INSTANCE_ADMIN_EMAILS ?? "")
    .split(",")
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean);
  if (emails.some((email) => !EMAIL.test(email))) {
    if (!reportedInvalid) {
      reportedInvalid = true;
      logger.info({ component: "instance-admin" }, "INSTANCE_ADMIN_EMAILS has an invalid entry: no instance admins");
    }
    return new Set();
  }
  return new Set(emails);
}

/**
 * Env only, no query: safe to call in layouts. Only a verified address counts, always: a
 * listed address without an account (not created yet, or deleted) could otherwise be claimed
 * by whoever signs up with it first.
 */
export function isInstanceAdmin(user: { email: string; emailVerified: boolean }): boolean {
  return user.emailVerified && instanceAdminEmails().has(user.email.toLowerCase());
}
