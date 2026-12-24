import { z } from "zod";
import type { DeliveryContext } from "./types";
import { compareHosts } from "@/lib/webhook-loop/same-host";

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/** Escapes multi-line text for HTML, where a plain newline would be shown as a space. */
export function escapeHtmlLines(text: string): string {
  return escapeHtml(text).replace(/\r\n?|\n/g, "<br>");
}

// Notification text comes from whoever sent the webhook: it must not notify people or hide where
// a link goes. A zero-width space breaks chat syntax without a visible change and, unlike a
// backslash, works in every Markdown dialect.
const ZWSP = "\u200b";

/** Breaks `@channel`, `@user`, `@**all**`; keeps email addresses. In a URL the @ is encoded, so the link still works. */
function breakMentions(text: string): string {
  return text.replace(/https?:\/\/[^\s<>|]+|(?<![\p{L}\p{N}])@/gu, (m) => (m === "@" ? m + ZWSP : m.replaceAll("@", "%40")));
}

/** `<url|label>`, Slack's link syntax, as "label (url)". */
function showSlackLinks(text: string): string {
  return text.replace(/<(https?:\/\/[^\s|<>]+)\|([^<>\n]*)>/g, "$2 ($1)");
}

/** Turns Markdown links and images into "label (url)", so the reader sees where they go. */
export function showMarkdownLinks(text: string): string {
  return text
    .replace(/!?\[([^[\]\n]*)\]\((https?:\/\/[^\s()<>]+)\)/g, "$1 ($2)")
    // Everything else that could still be a link: other targets, nesting, `[label]: url` definitions.
    .replace(/\](?=[(:])/g, `]${ZWSP}`);
}

/**
 * Untrusted text for chats with Markdown and @ mentions. Mattermost also turns `<!channel>` into
 * @channel and `<url|label>` into a link in incoming webhooks; Rocket.Chat knows the latter too.
 */
export function neutralizeChatText(text: string): string {
  return breakMentions(showMarkdownLinks(showSlackLinks(text)).replace(/<(?=!|[^\n|]*\|[^\n>]*>)/g, "‹"));
}

/**
 * Untrusted text for Slack mrkdwn: `&`, `<` and `>` escaped as Slack's docs require. Entities of a
 * Slack-compatible sender stay as they are. A bare @here would still be parsed as a mention.
 */
export function escapeSlack(text: string): string {
  return breakMentions(
    showSlackLinks(text)
      .replace(/<(https?:\/\/[^\s|<>]+)>/g, "$1")
      .replace(/&(?!(?:amp|lt|gt);)/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;"),
  );
}

/** Basic auth header value for `user:pass` credentials. */
export function basicAuthHeader(user: string, pass: string): string {
  return `Basic ${btoa(`${user}:${pass}`)}`;
}

/**
 * Idempotency key for providers that drop repeats: the same for every automatic retry of a
 * delivery or failure alert. A manual resend must arrive again, so it brings a key of its own;
 * channel tests have neither that nor a trace and get a new key each time.
 */
export function idempotencyKey(context: DeliveryContext): string {
  return context.idempotencyKey ?? (context.trace ? context.deliveryId : crypto.randomUUID());
}

/** Joins a base URL (trailing slash optional) with a path (leading slash optional). */
export function joinUrl(base: string, path: string): string {
  return `${base.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`;
}

export const SAME_HOST_ERROR =
  "Webhook channels can't point at this Alphorn instance. Use a channel directly on your webhook instead.";

export function getAppUrl(): string {
  const u = process.env.BETTER_AUTH_URL;
  if (!u) throw new Error("BETTER_AUTH_URL is required");
  return u;
}

/** True when `url` resolves to this Alphorn instance - used to block webhook loops. */
export function isSameHostAsApp(url: string): boolean {
  return compareHosts(url, getAppUrl());
}

/**
 * Adds the same-host loop guard to a URL string schema so no channel can be
 * pointed back at this Alphorn instance's own receiver. Also refuses credentials in the URL.
 */
export function refineNotAppHost(schema: z.ZodString) {
  return schema
    .refine((url) => !isSameHostAsApp(url), { message: SAME_HOST_ERROR })
    // fetch refuses these URLs, so such a channel could never deliver.
    .refine((url) => !URL.parse(url)?.username && !URL.parse(url)?.password, {
      message: "The URL must not contain a username or password",
    });
}

/** Shared config schema for channels that take a single webhook URL. */
export function webhookUrlConfigSchema() {
  return z.object({
    webhookUrl: refineNotAppHost(z.string().url("Must be a valid URL")),
  });
}
