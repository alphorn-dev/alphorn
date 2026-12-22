import { getWebhookBodyLimit } from "@/lib/http/body-limit";

const MIN_BUFFER_BYTES = 4 * 1024 * 1024;

/**
 * A client with more unread data than this is disconnected at the next write. Checked before
 * the write, so a single event of any size never cuts off a client that keeps up.
 */
export function getMaxBufferedBytes(): number {
  return Math.max(MIN_BUFFER_BYTES, 4 * getWebhookBodyLimit());
}

/**
 * Body limit of the standalone server's /publish: whatever the receiver accepted has to fit.
 * Re-serializing can make a payload up to 4.4 times as long (1e20 becomes 100000000000000000000);
 * the fixed part is for message (4000 characters), title, tags and headers.
 */
export function getPublishBodyLimit(): number {
  return 5 * getWebhookBodyLimit() + 64 * 1024;
}
