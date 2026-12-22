import { randomBytes } from "crypto";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "./db";

export class RateLimitError extends Error {
  constructor(public readonly retryAfterMs: number) {
    super("Rate limit exceeded");
    this.name = "RateLimitError";
  }
}

// One atomic upsert so the cap holds under concurrent workers. Semantics:
// a fixed window that starts with its first request and ends windowMs later,
// whatever happens in between; `lastRequest` (Better Auth's column name) holds
// that start. `count` may exceed `limit` (rejections still increment it) - only
// `count <= limit` means accepted.
export async function enforceRateLimit(
  key: string,
  limit: number,
  windowMs: number,
): Promise<void> {
  const now = BigInt(Date.now());
  const cutoff = now - BigInt(windowMs);
  const id = randomBytes(12).toString("hex");

  const [row] = await prisma.$queryRaw<Array<{ count: number; lastRequest: bigint }>>`
    INSERT INTO "RateLimit" ("id", "key", "count", "lastRequest")
    VALUES (${id}, ${key}, 1, ${now})
    ON CONFLICT ("key") DO UPDATE SET
      "count" = CASE
        WHEN "RateLimit"."lastRequest" < ${cutoff} THEN 1
        ELSE "RateLimit"."count" + 1
      END,
      "lastRequest" = CASE
        WHEN "RateLimit"."lastRequest" < ${cutoff} THEN ${now}
        ELSE "RateLimit"."lastRequest"
      END
    RETURNING "count", "lastRequest"
  `;

  if (row.count > limit) {
    throw new RateLimitError(windowMs - Number(now - row.lastRequest));
  }
}

/**
 * Reserve the next free send slot of `key`, at most `limit` per window, and return its time in ms
 * (not in the future = send now). null when the next free slot is not before `deadline`; nothing is
 * reserved then. One atomic upsert like enforceRateLimit, but the row describes the last window
 * with a reservation: `lastRequest` is its start, possibly in the future, `count` its used slots.
 * A full window moves the row to the next one. Better Auth deletes rows by the age of
 * `lastRequest`, so it never removes one with slots still ahead.
 */
export async function reserveSlot(
  key: string,
  limit: number,
  windowMs: number,
  deadline: number,
): Promise<number | null> {
  const now = BigInt(Date.now());
  const window = BigInt(windowMs);
  const id = randomBytes(12).toString("hex");
  const start = Prisma.sql`CASE
    WHEN "RateLimit"."lastRequest" + ${window} <= ${now} THEN ${now}
    WHEN "RateLimit"."count" < ${limit} THEN "RateLimit"."lastRequest"
    ELSE "RateLimit"."lastRequest" + ${window}
  END`;

  const rows = await prisma.$queryRaw<Array<{ lastRequest: bigint }>>`
    INSERT INTO "RateLimit" ("id", "key", "count", "lastRequest")
    VALUES (${id}, ${key}, 1, ${now})
    ON CONFLICT ("key") DO UPDATE SET
      "count" = CASE
        WHEN "RateLimit"."lastRequest" + ${window} > ${now} AND "RateLimit"."count" < ${limit}
          THEN "RateLimit"."count" + 1
        ELSE 1
      END,
      "lastRequest" = ${start}
    WHERE ${start} < ${BigInt(deadline)}
    RETURNING "lastRequest"
  `;
  return rows.length > 0 ? Number(rows[0].lastRequest) : null;
}
