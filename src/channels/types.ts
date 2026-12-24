import { z } from "zod";

export interface Notification {
  title: string | null;
  message: string;
  priority?: number;
  tags?: string[];
  payload?: Record<string, unknown>;
  /** Original request headers, filtered on receive (see lib/forward-headers.ts). */
  headers?: Record<string, string>;
}

export interface ConfigField {
  key: string;
  label: string;
  type: "text" | "textarea" | "number" | "password" | "select" | "keyvalue" | "switch";
  placeholder?: string;
  required?: boolean;
  helpText?: string;
  options?: { label: string; value: string }[];
  default?: unknown;
}

export interface OAuthConfig {
  getAuthUrl(organizationId: string, redirectUri: string): string;
  handleCallback(
    code: string,
    redirectUri: string
  ): Promise<Record<string, unknown>>;
}

export interface ChannelOption {
  id: string;
  name: string;
  type: string;
}

export interface DeliveryContext {
  channelId: string;
  /** The channel's current publicId; SSE streams are keyed by it so rotating it cuts old streams off. */
  channelPublicId?: string;
  deliveryId: string;
  trace?: string[];
  /** Set for a manual resend, see idempotencyKey() in ./utils.ts. */
  idempotencyKey?: string;
}

export interface ChannelHandler<TConfig = unknown> {
  type: string;
  displayName: string;
  description: string;
  icon: string;
  setupGuide?: string;
  configSchema: z.ZodType<TConfig>;
  configFields: ConfigField[];
  oauth?: OAuthConfig;
  /**
   * The send starts work that can't be undone (an agent run, an issue). The worker then never
   * sends a delivery a second time on its own, not even after a crash mid-send.
   */
  atMostOnce?: true;
  send(config: TConfig, notification: Notification, context: DeliveryContext): Promise<void>;
  test?(config: TConfig): Promise<void>;
}
