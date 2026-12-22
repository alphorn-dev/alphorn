import { prisma } from "./db";
import { logger } from "./logger";
import { getQueue, DELIVERY_QUEUE } from "./queue";

export interface PersistMessageInput {
  webhookId: string;
  title: string | null;
  message: string;
  priority: number | null;
  tags: string[];
  payload: Record<string, unknown> | null;
  // Pre-serialized payload (e.g. the receiver's raw request body) to skip a
  // redundant re-stringify on the hot path. Must be JSON equal to `payload`.
  payloadJson?: string;
  /** Request headers for the Forward channel, already filtered by pickForwardHeaders. */
  headers?: Record<string, string>;
  channelIds: string[];
  trace?: string[];
}

export async function persistMessageAndEnqueueDeliveries(
  input: PersistMessageInput,
): Promise<{ messageId: string }> {
  const { webhookId, title, message, priority, tags, payload, channelIds, trace } =
    input;

  // Warm the queue client while we write so its start-up overlaps with the DB.
  const queuePromise = channelIds.length > 0 ? getQueue() : null;
  // Awaited below; failing while the insert still runs must not be an unhandled rejection.
  queuePromise?.catch(() => {});

  // NULL for text bodies: the worker treats any stored payload (even {}) as
  // JSON, so the Forward channel would send "{}" instead of the message text.
  const payloadJson = input.payloadJson ?? (payload ? JSON.stringify(payload) : null);
  const headersJson = input.headers ? JSON.stringify(input.headers) : null;

  // One round-trip: insert the Message and all Deliveries via a CTE, and
  // return both the message id and the freshly-minted deliveries. This
  // replaces an interactive $transaction (BEGIN + 2 inserts + COMMIT = 4 RT)
  // plus a follow-up findMany readback.
  const rows = await prisma.$queryRaw<
    Array<{ messageId: string; deliveries: Array<{ id: string; channelId: string }> }>
  >`
    WITH m AS (
      INSERT INTO "Message"
        ("webhookId", "organizationId", "title", "message", "priority", "tags", "payload", "headers")
      SELECT w."id", w."organizationId", ${title}, ${message}, ${priority}::int,
         ${tags}::text[], ${payloadJson}::jsonb, ${headersJson}::jsonb
      FROM "Webhook" w WHERE w."id" = ${webhookId}
      RETURNING "id", "organizationId"
    ),
    d AS (
      INSERT INTO "Delivery" ("messageId", "channelId", "updatedAt")
      SELECT m."id", c.channel_id, now()
      FROM m CROSS JOIN unnest(${channelIds}::text[]) AS c(channel_id)
      RETURNING "id", "channelId"
    ),
    -- Quota usage counter (see UsageCounter in schema.prisma). Unreferenced
    -- data-modifying CTEs still run, in the same statement as the insert.
    u AS (
      INSERT INTO "UsageCounter" ("organizationId", "hour", "count")
      SELECT m."organizationId", date_trunc('hour', now() AT TIME ZONE 'UTC'), 1
      FROM m
      ON CONFLICT ("organizationId", "hour")
        DO UPDATE SET "count" = "UsageCounter"."count" + 1
    )
    SELECT
      m."id"::text AS "messageId",
      COALESCE(
        (SELECT json_agg(json_build_object('id', d."id", 'channelId', d."channelId")) FROM d),
        '[]'::json
      ) AS "deliveries"
    FROM m
  `;

  const { messageId, deliveries } = rows[0];

  if (queuePromise && deliveries.length > 0) {
    // The message is stored: an error here would make the sender retry and store it twice.
    // The worker's sweep enqueues rows that never got a job (src/worker/sweep.ts).
    try {
      const queue = await queuePromise;
      await queue.insert(
        DELIVERY_QUEUE,
        deliveries.map(({ id, channelId }) => ({
          data: {
            deliveryId: id,
            ...(trace !== undefined ? { trace } : {}),
          },
          group: { id: channelId }, // limits the worker slots per channel, see src/worker/index.ts
        })),
      );
    } catch (err) {
      logger.error(
        { err, component: "delivery", messageId, deliveryCount: deliveries.length },
        "Could not enqueue deliveries, left to the sweep",
      );
    }
  }

  return { messageId };
}
