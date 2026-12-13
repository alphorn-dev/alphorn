import { z } from "zod";
import { registerChannel } from "./registry";
import { postAtMostOnce } from "./at-most-once";
import { truncate } from "./truncate";
import { meta } from "./claude-code-task.meta";

// Fire API limit for the `text` field.
const TEXT_MAX = 65_536;

const configSchema = z.object({
  // The Fire URL as shown in the task's API trigger panel. Pinned to Anthropic's host so the token never goes elsewhere.
  fireUrl: z
    .string()
    .trim()
    .regex(
      /^https:\/\/api\.anthropic\.com\/v1\/claude_code\/routines\/trig_[A-Za-z0-9]+\/fire$/,
      "Must be the Fire URL, like https://api.anthropic.com/v1/claude_code/routines/trig_.../fire",
    ),
  // Printable ASCII only: a pasted line break would otherwise end up in the fetch error text.
  token: z
    .string()
    .trim()
    .min(1, "Token is required")
    .regex(/^[\x21-\x7e]+$/, "Token contains spaces or invalid characters"),
});

registerChannel({
  ...meta,
  configSchema,
  atMostOnce: true,
  async send(config, notification) {
    const lines = [
      notification.title && `Title: ${notification.title}`,
      notification.priority != null && `Priority: ${notification.priority}`,
      notification.tags?.length && `Tags: ${notification.tags.join(", ")}`,
    ].filter(Boolean);
    const text = lines.length ? `${lines.join("\n")}\n\n${notification.message}` : notification.message;

    await postAtMostOnce(
      config.fireUrl,
      {
        headers: {
          Authorization: `Bearer ${config.token}`,
          "anthropic-version": "2023-06-01",
          "anthropic-beta": "experimental-cc-routine-2026-04-01",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ text: truncate(text, TEXT_MAX) }),
      },
      "Claude Code",
    );
  },
});
