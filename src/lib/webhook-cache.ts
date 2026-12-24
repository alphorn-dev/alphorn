import { Client } from "pg";
import { prisma } from "./db";
import { logger } from "./logger";
import type { ExtractMode } from "./webhook-extract/mode";

// Shape returned to the webhook route. This is a subset of the full Prisma
// object with only the fields the receiver hot path needs, plus the related
// Subscription row for in-line quota checks.
export interface CachedWebhook {
  id: string;
  organizationId: string;
  publicId: string;
  apiKeyHash: string;
  requireAuth: boolean;
  enabled: boolean;
  extractMode: ExtractMode;
  extractSource: string | null;
  titleTemplate: string | null;
  messageTemplate: string | null;
  tagsTemplate: string | null;
  priorityTemplate: string | null;
  channels: Array<{
    channelId: string;
    enabled: boolean;
    filter: unknown;
    channel: { id: string; enabled: boolean };
  }>;
  subscription: {
    plan: string;
    status: string;
    currentPeriodStart: Date | null;
    currentPeriodEnd: Date | null;
    overrideMessageLimit: number | null;
    overrideWebhookLimit: number | null;
    overrideChannelLimit: number | null;
    overrideRetentionDays: number | null;
    purchasedPacks: number;
    manualPlanExpiresAt: Date | null;
    paddleSubscriptionId: string | null;
  };
}

interface CacheEntry {
  value: CachedWebhook | null;
  fetchedAt: number;
}

// TTL acts as a safety net in case LISTEN/NOTIFY misses an event (dropped
// connection, replication lag if the reader ever moves to a replica, etc.).
// Short enough that admin changes propagate quickly; long enough to matter
// under sustained webhook traffic.
const CACHE_TTL_MS = 30_000;
const NEGATIVE_CACHE_TTL_MS = 5_000;
const MAX_CACHE_ENTRIES = 5_000;
// Unknown publicIds live in their own, smaller map: anyone can mint them, and
// sharing the FIFO with real webhooks would let a flood of random ids evict
// the hot entries.
const MAX_NEGATIVE_CACHE_ENTRIES = 1_000;

const NOTIFY_CHANNEL = "alphorn_cache_invalidate";

const globalForCache = globalThis as unknown as {
  webhookCache?: Map<string, CacheEntry>;
  webhookNegativeCache?: Map<string, CacheEntry>;
  webhookCacheListener?: ListenerState;
  webhookCacheGenerations?: GenerationState;
};

const cache = (globalForCache.webhookCache ??= new Map<string, CacheEntry>());
const negativeCache = (globalForCache.webhookNegativeCache ??= new Map<string, CacheEntry>());

// Invalidation generations close a lost-update race in getCachedWebhook: a
// NOTIFY arriving between its DB read and cache.set would delete nothing (the
// entry isn't cached yet) and the stale pre-update row would then be cached
// for a full TTL. Fetches capture the generations before the DB read and skip
// caching when either changed. The per-publicId map is cleared on full flush
// (the global bump already invalidates its captures), which keeps it bounded.
interface GenerationState {
  global: number;
  byPublicId: Map<string, number>;
}

const generations = (globalForCache.webhookCacheGenerations ??= {
  global: 0,
  byPublicId: new Map<string, number>(),
});

interface ListenerState {
  client: Client | null;
  starting: Promise<void> | null;
  // Set after a failed LISTEN setup (e.g. database restarting): no new attempt
  // before this timestamp. The cache works in TTL-only mode meanwhile.
  retryAfter: number;
}

const LISTEN_RETRY_MS = 60_000;

function getListenerState(): ListenerState {
  return (globalForCache.webhookCacheListener ??= {
    client: null,
    starting: null,
    retryAfter: 0,
  });
}

// Flush the entire cache. Used when the invalidation scope is broader than a
// single webhook (channel/subscription/webhook-channel edits, listener errors).
function flushCache(reason: string): void {
  generations.global++;
  generations.byPublicId.clear();
  negativeCache.clear();
  if (cache.size === 0) return;
  logger.debug(
    { component: "webhook-cache", reason, size: cache.size },
    "Flushing webhook cache",
  );
  cache.clear();
}

// Invalidate a single publicId entry. Used for `Webhook:<publicId>` NOTIFY
// payloads, which cover the common case of a direct webhook edit (rename,
// toggle, template change, soft-delete).
function invalidatePublicId(publicId: string, reason: string): void {
  // Bump even when nothing is cached yet: a fetch may be in flight and must
  // see this invalidation via the generation check in getCachedWebhook.
  generations.byPublicId.set(
    publicId,
    (generations.byPublicId.get(publicId) ?? 0) + 1,
  );
  negativeCache.delete(publicId);
  if (!cache.delete(publicId)) return;
  logger.debug(
    { component: "webhook-cache", reason, publicId },
    "Invalidated webhook cache entry",
  );
}

// Route a NOTIFY payload to targeted invalidation where possible, full flush
// otherwise. Payload shape is `<Table>:<key>` per the migration trigger.
// Only `Webhook:<publicId>` keys the cache directly; the others would need a
// reverse index and fall back to a full flush.
function handleInvalidate(payload: string): void {
  const colon = payload.indexOf(":");
  if (colon > 0) {
    const table = payload.slice(0, colon);
    const key = payload.slice(colon + 1);
    if (table === "Webhook" && key) {
      invalidatePublicId(key, `notify:${payload}`);
      return;
    }
  }
  flushCache(`notify:${payload}`);
}

async function startListener(): Promise<void> {
  const state = getListenerState();
  if (state.client || Date.now() < state.retryAfter) return;
  if (state.starting) return state.starting;

  state.starting = (async () => {
    const client = new Client({ connectionString: process.env.DATABASE_URL });
    client.on("notification", (msg) => {
      if (msg.channel !== NOTIFY_CHANNEL) return;
      handleInvalidate(msg.payload ?? "");
    });
    client.on("error", (err) => {
      logger.warn(
        { component: "webhook-cache", err: err.message },
        "LISTEN client error - cache falls back to TTL-only until reconnect",
      );
      // Drop and close the client; next cache miss will retry startListener.
      if (state.client === client) state.client = null;
      void client.end().catch(() => {});
      flushCache("listener-error");
    });
    client.on("end", () => {
      if (state.client !== client) return;
      state.client = null;
      logger.warn({ component: "webhook-cache" }, "LISTEN connection ended - reconnecting on next cache miss");
    });
    try {
      await client.connect();
      await client.query(`LISTEN ${NOTIFY_CHANNEL}`);
      state.client = client;
      logger.info({ component: "webhook-cache" }, "LISTEN started");
    } catch (err) {
      logger.warn(
        {
          component: "webhook-cache",
          err: err instanceof Error ? err.message : String(err),
        },
        "Could not start LISTEN - TTL-only mode, retrying in 60 s",
      );
      state.retryAfter = Date.now() + LISTEN_RETRY_MS;
      try {
        await client.end();
      } catch {
        // ignore close failure
      }
    } finally {
      state.starting = null;
    }
  })();

  return state.starting;
}

async function fetchWebhook(publicId: string): Promise<CachedWebhook | null> {
  // Soft-deleted webhooks must look like they no longer exist on the public
  // receiver. We still query by the unique publicId (to stay on the index) and
  // then discard the row if it's tombstoned.
  const row = await prisma.webhook.findUnique({
    where: { publicId },
    include: {
      channels: {
        include: {
          channel: { select: { id: true, enabled: true } },
        },
      },
      organization: {
        include: {
          subscription: {
            select: {
              plan: true,
              status: true,
              currentPeriodStart: true,
              currentPeriodEnd: true,
              overrideMessageLimit: true,
              overrideWebhookLimit: true,
              overrideChannelLimit: true,
              overrideRetentionDays: true,
              purchasedPacks: true,
              manualPlanExpiresAt: true,
              paddleSubscriptionId: true,
            },
          },
        },
      },
    },
  });
  if (!row || row.deletedAt !== null) return null;

  // A Subscription row is guaranteed to exist by the create-on-org trigger.
  // If it's missing (e.g. the migration hasn't run yet), fall back to the
  // upsert path so we never crash the hot path on a legacy org.
  const subscription = row.organization.subscription ?? (await ensureSubscription(row.organizationId));

  return {
    id: row.id,
    organizationId: row.organizationId,
    publicId: row.publicId,
    apiKeyHash: row.apiKeyHash,
    requireAuth: row.requireAuth,
    enabled: row.enabled,
    // Only written through the Zod-validated webhook actions.
    extractMode: row.extractMode as ExtractMode,
    extractSource: row.extractSource,
    titleTemplate: row.titleTemplate,
    messageTemplate: row.messageTemplate,
    tagsTemplate: row.tagsTemplate,
    priorityTemplate: row.priorityTemplate,
    channels: row.channels.map((wc) => ({
      channelId: wc.channelId,
      enabled: wc.enabled,
      filter: wc.filter,
      channel: { id: wc.channel.id, enabled: wc.channel.enabled },
    })),
    subscription,
  };
}

async function ensureSubscription(
  organizationId: string,
): Promise<CachedWebhook["subscription"]> {
  const created = await prisma.subscription.upsert({
    where: { organizationId },
    create: { organizationId, plan: "free", status: "active" },
    update: {},
    select: {
      plan: true,
      status: true,
      currentPeriodStart: true,
      currentPeriodEnd: true,
      overrideMessageLimit: true,
      overrideWebhookLimit: true,
      overrideChannelLimit: true,
      overrideRetentionDays: true,
      purchasedPacks: true,
      manualPlanExpiresAt: true,
      paddleSubscriptionId: true,
    },
  });
  return created;
}

export async function getCachedWebhook(
  publicId: string,
): Promise<CachedWebhook | null> {
  // Start the LISTEN client opportunistically on first access. We don't wait
  // for it - if it fails we fall back to TTL-only, and in the meantime this
  // request still gets the fresh row it just fetched.
  const state = getListenerState();
  if (!state.client && !state.starting && Date.now() >= state.retryAfter) {
    void startListener();
  }

  const now = Date.now();
  const cached = cache.get(publicId) ?? negativeCache.get(publicId);
  if (cached) {
    const ttl = cached.value === null ? NEGATIVE_CACHE_TTL_MS : CACHE_TTL_MS;
    if (now - cached.fetchedAt < ttl) {
      return cached.value;
    }
    cache.delete(publicId);
    negativeCache.delete(publicId);
  }

  // Capture generations before the read so an invalidation racing the fetch
  // is detected below - the row we get back may predate the update.
  const globalGen = generations.global;
  const publicIdGen = generations.byPublicId.get(publicId) ?? 0;

  const value = await fetchWebhook(publicId);

  if (
    generations.global === globalGen &&
    (generations.byPublicId.get(publicId) ?? 0) === publicIdGen
  ) {
    const target = value === null ? negativeCache : cache;
    const max = value === null ? MAX_NEGATIVE_CACHE_ENTRIES : MAX_CACHE_ENTRIES;
    if (target.size >= max) {
      // Drop the oldest insertion - Map preserves insertion order.
      const oldest = target.keys().next().value;
      if (oldest !== undefined) target.delete(oldest);
    }
    target.set(publicId, { value, fetchedAt: now });
  }
  return value;
}

// Clear every cached entry. Useful for tests and for ops-level manual
// invalidation. Does not close the LISTEN client; subsequent calls continue
// to benefit from future NOTIFY events.
export function flushWebhookCache(): void {
  flushCache("manual");
}

// Test-only hook: resets cache AND listener state so individual cases start
// from a clean slate.
export function _resetWebhookCacheForTests(): void {
  cache.clear();
  negativeCache.clear();
  generations.global = 0;
  generations.byPublicId.clear();
  const state = globalForCache.webhookCacheListener;
  if (state?.client) {
    void state.client.end().catch(() => {});
  }
  globalForCache.webhookCacheListener = undefined;
}
