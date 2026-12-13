/**
 * "auto" extraction mode: recognizes well-known webhook sources by header or
 * payload shape and formats a readable notification per event type. Returns
 * null for unknown sources so the caller falls back to the generic heuristic.
 * Each source lives in ./sources/<name>.ts and is registered in ./sources/index.ts.
 */

import { SOURCES, sourceById } from "./sources";
import type { AutoResult, Body } from "./sources/util";

export type { AutoResult };

/**
 * `headers` keys must be lowercase (as produced by `Headers.forEach`).
 * `sourceId` is the sender chosen on the webhook: only that source is asked, so detection
 * order and overlapping payload shapes no longer matter. An id this version does not know
 * (a removed source) falls back to detection.
 */
export function extractAuto(
  body: Body,
  headers: Record<string, string>,
  sourceId?: string | null
): AutoResult | null {
  const chosen = sourceId ? sourceById(sourceId) : undefined;
  const source = chosen
    ? chosen.detect(body, headers) && chosen
    : SOURCES.find((s) => s.detect(body, headers));
  return source ? source.extract(body, headers) : null;
}
