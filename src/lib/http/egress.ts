import { Agent, Dispatcher1Wrapper, ProxyAgent, setGlobalDispatcher } from "undici";
import { logger } from "@/lib/logger";

let configured = false;

export function configureEgressProxy() {
  if (configured) return;
  const url = process.env.EGRESS_PROXY_URL;
  if (!url) return;

  setGlobalDispatcher(new ProxyAgent(url));
  configured = true;
  logger.info({ component: "egress" }, "Egress proxy configured");
}

let direct: Dispatcher1Wrapper | undefined;

/**
 * fetch options that skip the egress proxy, which refuses private addresses. ONLY for Alphorn's own
 * services whose URL comes from the operator's env (today: SSE_SERVER_URL). Never for a URL a user
 * can influence. It applies to the single request, not to the host: a user's channel with the same
 * URL still goes through the proxy.
 */
export function internalServiceFetchOptions(): RequestInit {
  if (!process.env.EGRESS_PROXY_URL) return {};
  // The wrapper adapts the undici package's dispatcher to the older undici inside Node's fetch.
  direct ??= new Dispatcher1Wrapper(new Agent());
  return { dispatcher: direct } as RequestInit;
}
