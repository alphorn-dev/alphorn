// Shared helpers for source formatters. Payloads are untrusted: read every
// field through `str`/`num`/`list`, which only accept the expected type, so a
// malformed payload degrades to missing text instead of throwing.

import { resolvePath } from "@/lib/safe-path";

export { resolvePath };

export type Body = Record<string, unknown>;

export interface AutoResult {
  title: string;
  message: string;
  priority: number | null;
  tags: string[];
}

export const MAX_LIST_ITEMS = 10;
export const MAX_BODY_EXCERPT = 500;

export function str(obj: unknown, path: string): string {
  const value = resolvePath(obj, path);
  return typeof value === "string" ? value : "";
}

export function num(obj: unknown, path: string): number | null {
  const value = resolvePath(obj, path);
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function list(obj: unknown, path: string): unknown[] {
  const value = resolvePath(obj, path);
  return Array.isArray(value) ? value : [];
}

/** The first `max` characters, without half an emoji (a lone surrogate) at the cut. */
export function cut(text: string, max: number): string {
  const head = text.slice(0, max);
  return /[\uD800-\uDBFF]$/.test(head) ? head.slice(0, -1) : head;
}

export function excerpt(text: string): string {
  const trimmed = text.trim();
  return trimmed.length > MAX_BODY_EXCERPT
    ? `${cut(trimmed, MAX_BODY_EXCERPT)}…`
    : trimmed;
}

export function lines(...parts: string[]): string {
  return parts.filter(Boolean).join("\n");
}

/** Own-key lookup: untrusted keys like "constructor" must not hit Object.prototype. */
export function lookup<T>(map: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(map, key) ? map[key] : undefined;
}

/**
 * Exact base units to a decimal string by string shifting, never floats:
 * ("27654", 8) -> "0.00027654". `raw` is an optionally signed digit string or a safe
 * integer, `decimals` an integer 0..36 or its digit string. Null for anything else.
 */
export function fromBaseUnits(raw: unknown, decimals: unknown): string | null {
  const digits = typeof raw === "number" && Number.isSafeInteger(raw) ? String(raw) : raw;
  const places = typeof decimals === "string" && /^\d{1,2}$/.test(decimals) ? Number(decimals) : decimals;
  if (typeof digits !== "string" || typeof places !== "number" || !Number.isInteger(places) || places < 0 || places > 36) {
    return null;
  }
  const match = /^([-+]?)(\d+)$/.exec(digits);
  if (!match) return null;
  const padded = match[2].padStart(places + 1, "0");
  const whole = padded.slice(0, padded.length - places).replace(/^0+(?=\d)/, "");
  const fraction = padded.slice(padded.length - places).replace(/0+$/, "");
  const sign = match[1] === "-" && (whole !== "0" || fraction) ? "-" : "";
  return `${sign}${whole}${fraction ? `.${fraction}` : ""}`;
}

export function tags(...values: string[]): string[] {
  return [...new Set(values.filter(Boolean))];
}

// Stripe's lists (https://docs.stripe.com/currencies#zero-decimal), which cover Paddle's currencies
// too. Not Intl's fraction digits: those are 0 for HUF, IDR, COP, ISK, ... although both send hundredths.
const ZERO_DECIMAL = new Set([
  "BIF", "CLP", "DJF", "GNF", "JPY", "KMF", "KRW", "MGA", "PYG", "RWF", "VND", "VUV", "XAF", "XOF", "XPF",
]);
const THREE_DECIMAL = new Set(["BHD", "JOD", "KWD", "OMR", "TND"]);

/** An amount in the currency's minor unit (cents, or whole yen) as readable money. */
export function formatMinorUnits(amount: number, currency: string): string {
  const code = currency.toUpperCase();
  const digits = ZERO_DECIMAL.has(code) ? 0 : THREE_DECIMAL.has(code) ? 3 : 2;
  try {
    return new Intl.NumberFormat("en", { style: "currency", currency: code, maximumFractionDigits: digits }).format(
      amount / 10 ** digits
    );
  } catch {
    // Unknown ISO code from an untrusted payload.
    return `${amount} ${currency}`;
  }
}

/**
 * Tags taken from a list of any length: unique, and few enough to spread into `tags()`
 * (a huge array overflows the call stack). A message keeps at most 20 tags anyway.
 */
export function listTags(values: string[]): string[] {
  return [...new Set(values)].slice(0, 20);
}

/**
 * A known webhook source. `detect` must be cheap and specific: sources are
 * tried in order (see ./index.ts) and the first match wins.
 * `headers` keys are lowercase.
 */
export interface AutoSource {
  id: string;
  detect(body: Body, headers: Record<string, string>): boolean;
  extract(body: Body, headers: Record<string, string>): AutoResult;
}
