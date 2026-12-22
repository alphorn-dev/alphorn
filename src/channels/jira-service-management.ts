import { z } from "zod";
import { registerChannel } from "./registry";
import { GENIE_PRIORITIES, sendGenieAlert, testGenieAlert } from "./genie-alert";
import { meta } from "./jira-service-management.meta";

const configSchema = z.object({
  apiKey: z.string().trim().min(1, "API key is required"),
  priority: z.enum(GENIE_PRIORITIES).default("P3"),
});

const target = ({ apiKey, priority }: z.infer<typeof configSchema>) => ({
  provider: "Jira Service Management",
  // One host for every region.
  url: "https://api.atlassian.com/jsm/ops/integration/v2/alerts",
  apiKey,
  priority,
});

registerChannel({
  ...meta,
  configSchema,
  send: (config, notification, context) => sendGenieAlert(target(config), notification, context),
  test: (config) => testGenieAlert(target(config)),
});
