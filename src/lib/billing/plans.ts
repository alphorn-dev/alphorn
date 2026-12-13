export type PlanId = "free" | "pro" | "business" | "enterprise";

/** Projects a user may own on the free plan (hosted only); paid projects don't count. */
export const FREE_PROJECT_LIMIT = 3;

interface PlanLimits {
  messages: number;
  webhooks: number | null; // null = unlimited
  channels: number | null;
  retentionDays: number;
  messagePack: { amount: number } | null;
}

export interface EffectiveLimits {
  messages: number | null; // null = unlimited
  webhooks: number | null;
  channels: number | null;
  retentionDays: number | null; // null = keep forever
}

const PLANS: Record<PlanId, PlanLimits> = {
  free: {
    messages: 3000,
    webhooks: 3,
    channels: 3,
    retentionDays: 7,
    messagePack: null,
  },
  pro: {
    messages: 25000,
    webhooks: 15,
    channels: null,
    retentionDays: 30,
    messagePack: { amount: 10000 },
  },
  business: {
    messages: 500000,
    webhooks: null,
    channels: null,
    retentionDays: 90,
    messagePack: { amount: 10000 },
  },
  // Manual-only tier. Assigned by an admin via DB (or the future admin panel);
  // never sold through Paddle and therefore absent from getPaddlePriceId.
  enterprise: {
    messages: 1_000_000,
    webhooks: null,
    channels: null,
    retentionDays: 365,
    messagePack: null,
  },
};

export function getPlanLimits(plan: string): PlanLimits {
  return PLANS[plan as PlanId] ?? PLANS.free;
}

interface Overrides {
  overrideMessageLimit?: number | null;
  overrideWebhookLimit?: number | null;
  overrideChannelLimit?: number | null;
  overrideRetentionDays?: number | null;
}

export function resolveEffectiveLimits(
  plan: string,
  overrides: Overrides,
  purchasedPacks: number = 0,
): EffectiveLimits {
  const base = getPlanLimits(plan);

  function resolve(
    planDefault: number | null,
    override: number | null | undefined,
  ): number | null {
    if (override === -1) return null;
    if (override != null) return override;
    return planDefault;
  }

  let messages = resolve(base.messages, overrides.overrideMessageLimit);
  if (messages !== null && base.messagePack && purchasedPacks > 0) {
    messages += purchasedPacks * base.messagePack.amount;
  }

  return {
    messages,
    webhooks: resolve(base.webhooks, overrides.overrideWebhookLimit),
    channels: resolve(base.channels, overrides.overrideChannelLimit),
    // Any override <= 0 keeps messages forever: 0 or -1 as a day count would
    // put the retention cutoff in the future and delete everything.
    retentionDays:
      overrides.overrideRetentionDays != null && overrides.overrideRetentionDays <= 0
        ? null
        : (overrides.overrideRetentionDays ?? base.retentionDays),
  };
}

export function getPaddlePriceId(plan: PlanId): string | null {
  switch (plan) {
    case "pro":
      return process.env.PADDLE_PRICE_ID_PRO ?? null;
    case "business":
      return process.env.PADDLE_PRICE_ID_BUSINESS ?? null;
    default:
      return null;
  }
}

export function getMessagePackPriceId(): string | null {
  return process.env.PADDLE_PRICE_ID_MESSAGE_PACK ?? null;
}

// null for a price that is not one of our plan prices (e.g. a message pack
// item, or a price id the env no longer lists).
export function getPlanFromPriceId(priceId: string): PlanId | null {
  if (priceId === process.env.PADDLE_PRICE_ID_PRO) return "pro";
  if (priceId === process.env.PADDLE_PRICE_ID_BUSINESS) return "business";
  return null;
}
