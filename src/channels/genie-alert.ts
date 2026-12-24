import { fetchWithTimeout } from "./fetch";
import { subjectFallback } from "./subject";
import { throwIfNotOk } from "./errors";
import { truncate } from "./truncate";
import { idempotencyKey } from "./utils";
import { mapPriorityScale } from "@/lib/filter/schema";
import type { DeliveryContext, Notification } from "./types";

// Opsgenie's alert API, which Jira Service Management took over: same key header and body.

export const GENIE_PRIORITIES = ["P1", "P2", "P3", "P4", "P5"] as const;
const GENIE_PRIORITY_SCALE = ["P5", "P4", "P3", "P2", "P1"] as const;

// Hard limits: alert message 130 chars, description 15000 chars.
const MESSAGE_MAX = 130;
const DESCRIPTION_MAX = 15000;

type Target = {
  provider: string;
  url: string;
  apiKey: string;
  priority: (typeof GENIE_PRIORITIES)[number];
};

async function createAlert({ provider, url, apiKey }: Target, alert: Record<string, unknown>) {
  const res = await fetchWithTimeout(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `GenieKey ${apiKey}`,
    },
    body: JSON.stringify({ ...alert, source: "Alphorn" }),
  });
  await throwIfNotOk(res, provider);
}

export async function sendGenieAlert(target: Target, notification: Notification, context: DeliveryContext) {
  await createAlert(target, {
    alias: idempotencyKey(context),
    message: truncate(subjectFallback(notification.title, notification.message), MESSAGE_MAX),
    description: truncate(notification.message, DESCRIPTION_MAX),
    priority: mapPriorityScale(notification.priority, GENIE_PRIORITY_SCALE, target.priority),
  });
}

// Real alerts need to be closed, so the test message tells the user they can safely close it.
export async function testGenieAlert(target: Target) {
  await createAlert(target, {
    message: "Alphorn Test",
    description: `This is a test alert from Alphorn. If you see this, your ${target.provider} channel is configured correctly. You can close this alert.`,
    priority: target.priority,
  });
}
