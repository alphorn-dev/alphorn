import { z } from "zod";
import { registerChannel } from "./registry";
import { postAtMostOnce } from "./at-most-once";
import { truncate } from "./truncate";
import { meta } from "./github-issue.meta";

// GitHub issue limits: title 256 chars, body 65,536 chars.
const TITLE_MAX = 256;
const BODY_MAX = 65_536;
const COPILOT_LOGIN = "copilot-swe-agent[bot]";

const configSchema = z.object({
  // Printable ASCII only: a pasted line break would otherwise end up in the fetch error text.
  token: z
    .string()
    .trim()
    .min(1, "Token is required")
    .regex(/^[\x21-\x7e]+$/, "Token contains spaces or invalid characters"),
  repository: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/, "Must be owner/repo, e.g. acme/web")
    .refine((r) => !/\/\.{1,2}$/.test(r), "Must be owner/repo, e.g. acme/web"),
  labels: z.string().default(""),
  assignCopilot: z.boolean().default(false),
});

function firstLine(message: string): string {
  return message.split("\n").map((l) => l.trim()).find(Boolean) ?? "Alphorn alert";
}

registerChannel({
  ...meta,
  configSchema,
  atMostOnce: true,
  async send(config, notification) {
    const footer = [
      notification.priority != null && `Priority: ${notification.priority}`,
      notification.tags?.length && `Tags: ${notification.tags.join(", ")}`,
    ]
      .filter(Boolean)
      .join("\n");
    const body = footer
      ? `${truncate(notification.message, BODY_MAX - footer.length - 2)}\n\n${footer}`
      : truncate(notification.message, BODY_MAX);
    const labels = config.labels.split(",").map((l) => l.trim()).filter(Boolean);

    await postAtMostOnce(
      `https://api.github.com/repos/${config.repository}/issues`,
      {
        headers: {
          Authorization: `Bearer ${config.token}`,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          title: truncate(notification.title || firstLine(notification.message), TITLE_MAX),
          body,
          ...(labels.length && { labels }),
          ...(config.assignCopilot && { assignees: [COPILOT_LOGIN] }),
        }),
      },
      "GitHub",
    );
  },
});
