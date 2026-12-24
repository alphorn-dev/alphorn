import type { ChannelMeta } from "./meta-types";

export const meta: ChannelMeta = {
  type: "jira-service-management",
  displayName: "Jira Service Management",
  description: "Create alerts in Jira Service Management (successor of Opsgenie)",
  icon: "jira-service-management",
  hasTest: true,
  setupGuide: [
    "**Step 1: Create an API integration**",
    "In Jira Service Management, open your team's **Operations** page, go to **Integrations** > **Add integration**, search for **API**, enter a name and select **Continue**.",
    "",
    "**Step 2: Copy the API key**",
    "Copy the **API key** of the new integration. An Atlassian account API token does not work here.",
    "",
    "**Step 3: Turn the integration on**",
    "Select **Turn on integration**, otherwise no alerts are created.",
  ].join("\n"),
  configFields: [
    {
      key: "apiKey",
      label: "API Key",
      type: "password",
      required: true,
      helpText: "The key of an API integration (Operations > Integrations > Add integration > API), not an account API token.",
    },
    {
      key: "priority",
      label: "Default Priority",
      type: "select",
      required: true,
      helpText: "Used for messages without a priority",
      options: [
        { label: "P1 - Critical", value: "P1" },
        { label: "P2 - High", value: "P2" },
        { label: "P3 - Moderate", value: "P3" },
        { label: "P4 - Low", value: "P4" },
        { label: "P5 - Informational", value: "P5" },
      ],
    },
  ],
};
