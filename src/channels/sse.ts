import { z } from "zod";
import { registerChannel } from "./registry";
import { fetchWithTimeout } from "./fetch";
import { PermanentChannelError, throwIfNotOk } from "./errors";
import { internalServiceFetchOptions } from "@/lib/http/egress";
import { publish } from "@/lib/sse/connection-registry";
import { formatSseEvent, type SseConfig } from "@/lib/sse/format";
import { meta } from "./sse.meta";

const configSchema = z.object({
  format: z.enum(["json", "text"]).default("json"),
  includePriority: z.boolean().default(true),
  includeTags: z.boolean().default(true),
  includePayload: z.boolean().default(true),
});

registerChannel({
  ...meta,
  configSchema,
  async send(config, notification, context) {
    // Streams are registered under the stream URL's publicId: after it is
    // rotated, streams opened with the old URL get nothing anymore.
    const streamKey = context.channelPublicId;
    if (!streamKey) throw new PermanentChannelError("SSE delivery without the channel's publicId");
    const sseConfig: SseConfig = {
      format: config.format,
      includePriority: config.includePriority,
      includeTags: config.includeTags,
      includePayload: config.includePayload,
    };

    if (process.env.SSE_MODE === "standalone") {
      if (!process.env.SSE_SERVER_URL || !process.env.SSE_INTERNAL_SECRET) {
        throw new PermanentChannelError(
          "SSE_MODE=standalone requires SSE_SERVER_URL and SSE_INTERNAL_SECRET to be set",
          { internal: true }
        );
      }
      // Standalone mode: POST to external SSE server
      const url = `${process.env.SSE_SERVER_URL}/publish/${encodeURIComponent(streamKey)}`;
      const res = await fetchWithTimeout(url, {
        ...internalServiceFetchOptions(),
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${process.env.SSE_INTERNAL_SECRET}`,
        },
        body: JSON.stringify({ notification, config: sseConfig }),
      });
      await throwIfNotOk(res, "SSE server");
    } else {
      // A standalone worker has no browser connections - publishing to the
      // local registry would silently go nowhere while being marked delivered.
      if (process.env.MODE === "worker") {
        throw new PermanentChannelError(
          "SSE channels require the standalone SSE server (SSE_MODE=standalone + SSE_SERVER_URL) when the worker runs separately (MODE=worker)",
          { internal: true }
        );
      }
      // Embedded mode: write directly to connected clients
      const event = formatSseEvent(notification, sseConfig);
      publish(streamKey, event);
    }
  },
  // No test: a live stream only means something to a client already
  // connected via EventSource/curl, so a "send a test" button isn't useful.
  test: undefined,
});
