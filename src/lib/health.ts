import { prisma } from "@/lib/db";

// Monitors time out at ~10 s; a hung database must still answer 503 well before that.
const DB_TIMEOUT_MS = 2000;
// A delivery no worker picked up within this long means the worker is down or stuck.
// updatedAt as well: a rate-limited backlog keeps resetting its rows to PENDING, attempts 0.
const STALLED_AFTER_MS = 5 * 60_000;

/** True when a delivery has sat unpicked for too long. Rejects when the database is unreachable or slow. */
export async function hasStalledDeliveries(): Promise<boolean> {
  const before = new Date(Date.now() - STALLED_AFTER_MS);
  const stalled = await Promise.race([
    prisma.$queryRaw`SELECT 1`.then(() =>
      prisma.delivery.findFirst({
        where: { status: "PENDING", attempts: 0, createdAt: { lt: before }, updatedAt: { lt: before } },
        select: { id: true },
      }),
    ),
    new Promise<never>((_, reject) => setTimeout(reject, DB_TIMEOUT_MS, new Error("timeout")).unref()),
  ]);
  return !!stalled;
}
