import { ZodError } from "zod";

// An expected, user-facing failure of a server action. Inside runAction() it is returned to
// the client instead of thrown: React masks thrown action messages in production and Next
// reports them as request errors.
export class UserError extends Error {}

export type ActionResult<T = void> = { ok: true; data: T } | { ok: false; error: string };

// Server side: wrap the body of a mutating server action. UserError and Zod failures become
// { ok: false }; anything else (bugs, redirect(), notFound()) is rethrown unchanged.
export async function runAction<T>(fn: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (err) {
    if (err instanceof UserError) return { ok: false, error: err.message };
    if (err instanceof ZodError) {
      return { ok: false, error: err.issues[0]?.message ?? "Invalid input" };
    }
    throw err;
  }
}

// Client side: turn a failed result back into a thrown Error, so an existing
// try/catch with showError() keeps working and shows the real message.
export function unwrap<T>(result: ActionResult<T>): T {
  if (!result.ok) throw new Error(result.error);
  return result.data;
}
