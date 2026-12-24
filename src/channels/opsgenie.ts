import { z } from "zod";
import { registerChannel } from "./registry";
import { GENIE_PRIORITIES, sendGenieAlert, testGenieAlert } from "./genie-alert";
import { meta } from "./opsgenie.meta";

const configSchema = z.object({
  apiKey: z.string().min(1, "API key is required"),
  region: z.enum(["us", "eu"]).default("us"),
  priority: z.enum(GENIE_PRIORITIES).default("P3"),
});

const target = ({ apiKey, region, priority }: z.infer<typeof configSchema>) => ({
  provider: "Opsgenie",
  url: region === "eu" ? "https://api.eu.opsgenie.com/v2/alerts" : "https://api.opsgenie.com/v2/alerts",
  apiKey,
  priority,
});

registerChannel({
  ...meta,
  configSchema,
  send: (config, notification, context) => sendGenieAlert(target(config), notification, context),
  test: (config) => testGenieAlert(target(config)),
});
