import { randomBytes } from "crypto";
import { authorizeUrl, type GithubAppConfig } from "./app";

export const CONNECT_COOKIE = "alphorn_github_connect";
export const CALLBACK_PATH = "/api/github/callback";

export interface ConnectState {
  nonce: string;
  /** Set when GitHub sent us here after an installation; null for "start". */
  installationId: string | null;
  orgId: string;
}

export function baseUrl(): string {
  return process.env.BETTER_AUTH_URL || "http://localhost:3000";
}

/**
 * Step 1 of the connect flow: the state cookie (bound to the project and a nonce) and the
 * GitHub OAuth URL to send the user to. Only ever called from a POST (the server action on
 * /webhooks/github), so another site can't start the flow by linking here.
 */
export function beginConnect(config: GithubAppConfig, installationId: string | null, orgId: string) {
  const nonce = randomBytes(32).toString("base64url");
  const state: ConnectState = { nonce, installationId, orgId };
  return {
    url: authorizeUrl(config, nonce, new URL(CALLBACK_PATH, baseUrl()).toString()),
    cookie: {
      name: CONNECT_COOKIE,
      value: JSON.stringify(state),
      httpOnly: true,
      // Lax so the cookie survives the top-level redirect back from github.com.
      sameSite: "lax" as const,
      secure: baseUrl().startsWith("https://"),
      path: CALLBACK_PATH,
      maxAge: 600,
    },
  };
}
