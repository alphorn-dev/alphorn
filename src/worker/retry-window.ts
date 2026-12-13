// Kept apart from ./deliver so the dashboard can use it without bundling the
// channel registry and queue.

// Retry window: a delivery older than this is never sent, no matter what
// state it is in or when its job arrives. Shared with the sweep in ./sweep.ts.
export const MAX_DELIVERY_AGE_MS = 24 * 60 * 60 * 1000;

export function isWithinRetryWindow(createdAt: Date): boolean {
  return createdAt.getTime() >= Date.now() - MAX_DELIVERY_AGE_MS;
}
