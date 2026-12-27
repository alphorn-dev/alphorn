import type { AutoSource } from "./util";
import { agentHooksSource, namedAgentSources } from "./agent-hooks";
import { alchemySource } from "./alchemy";
import { alertmanagerSource, grafanaSource } from "./alertmanager";
import { arrSource } from "./arr";
import { awsSnsSource } from "./aws-sns";
import { azureMonitorSource } from "./azure-monitor";
import { betterStackSource } from "./better-stack";
import { bitbucketSource } from "./bitbucket";
import { braintrustSource } from "./braintrust";
import { btcpaySource } from "./btcpay";
import { circleciSource } from "./circleci";
import { claudePlatformSource } from "./claude-platform";
import { cloudflareSource } from "./cloudflare";
import { coinbaseCdpSource } from "./coinbase-cdp";
import { coolifySource } from "./coolify";
import { cursorAgentsSource } from "./cursor-agents";
import { datadogSource } from "./datadog";
import { dockerHubSource } from "./docker-hub";
import { gcpMonitoringSource } from "./gcp-monitoring";
import { geminiSource } from "./gemini";
import { giteaSource } from "./gitea";
import { githubSource } from "./github";
import { gitlabSource } from "./gitlab";
import { graylogSource } from "./graylog";
import { heliusSource } from "./helius";
import { jenkinsSource } from "./jenkins";
import { jiraSource } from "./jira";
import { lemonsqueezySource } from "./lemonsqueezy";
import { linearSource } from "./linear";
import { moralisSource } from "./moralis";
import { netlifySource } from "./netlify";
import { openaiSource } from "./openai";
import { opsgenieSource } from "./opsgenie";
import { overseerrSource } from "./overseerr";
import { paddleSource } from "./paddle";
import { pulsewardSource } from "./pulseward";
import { pagerdutySource } from "./pagerduty";
import { perplexitySource } from "./perplexity";
import { railwaySource } from "./railway";
import { safeSource } from "./safe";
import { sentrySource } from "./sentry";
import { shopifySource } from "./shopify";
import { statuspageSource } from "./statuspage";
import { stripeSource } from "./stripe";
import { supabaseSource } from "./supabase";
import { tenderlySource } from "./tenderly";
import { thirdwebSource } from "./thirdweb";
import { uptimeKumaSource } from "./uptime-kuma";
import { vercelSource } from "./vercel";

// Tried in order, first match wins. Header-based detection first, payload-shape
// detection after; a more specific source must come before the one it overlaps
// with (Gitea also sends X-GitHub-Event, Grafana is an Alertmanager superset).
export const SOURCES: AutoSource[] = [
  // Vendor header (some also fall back to a payload shape).
  giteaSource,
  githubSource,
  gitlabSource,
  bitbucketSource,
  sentrySource,
  pulsewardSource,
  linearSource,
  vercelSource,
  circleciSource,
  shopifySource,
  pagerdutySource,
  awsSnsSource,
  paddleSource,
  lemonsqueezySource,
  netlifySource,
  jiraSource,
  tenderlySource,
  thirdwebSource,
  btcpaySource,
  alchemySource,
  coinbaseCdpSource,
  openaiSource,
  stripeSource,
  // Payload shape only.
  claudePlatformSource,
  geminiSource,
  perplexitySource,
  cursorAgentsSource,
  braintrustSource,
  agentHooksSource,
  railwaySource,
  moralisSource,
  heliusSource,
  safeSource,
  azureMonitorSource,
  gcpMonitoringSource,
  statuspageSource,
  opsgenieSource,
  uptimeKumaSource,
  coolifySource,
  dockerHubSource,
  arrSource,
  overseerrSource,
  supabaseSource,
  betterStackSource,
  graylogSource,
  jenkinsSource,
  datadogSource,
  cloudflareSource,
  grafanaSource,
  alertmanagerSource,
];

const BY_ID = new Map([...SOURCES, ...namedAgentSources].map((source) => [source.id, source]));

/** A source by id, for webhooks that name their sender instead of relying on detection. */
export function sourceById(id: string): AutoSource | undefined {
  return BY_ID.get(id);
}
