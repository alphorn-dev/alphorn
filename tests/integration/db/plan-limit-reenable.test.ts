import { nanoid } from "nanoid";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db";
import { TEST_CHANNEL_TYPE } from "../helpers/test-channel";

// Billing on: getOrgLimits applies the free plan (3 webhooks, 3 channels).
process.env.PADDLE_API_KEY = "pdl_test_api_key";
process.env.PADDLE_WEBHOOK_SECRET = "pdl_test_webhook_secret";
process.env.PADDLE_PRICE_ID_PRO = "pri_test_pro";
process.env.PADDLE_PRICE_ID_BUSINESS = "pri_test_business";
process.env.PADDLE_PRICE_ID_MESSAGE_PACK = "pri_test_pack";
process.env.NEXT_PUBLIC_PADDLE_CLIENT_TOKEN = "test_client_token";

const auth = vi.hoisted(() => ({ orgId: "", userId: "usr_limits" }));
vi.mock("@/lib/auth/server", () => ({
  requireAdminOrOwner: async () => ({ orgId: auth.orgId, session: { user: { id: auth.userId } } }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { updateChannel } from "@/app/(dashboard)/channels/actions";
import { updateWebhook } from "@/app/(dashboard)/webhooks/actions";
import { getOrgLimits } from "@/lib/billing/subscription";
import { withinChannelLimit } from "@/lib/webhook-limit";
import { UserError } from "@/lib/action-result";

async function createChannel(enabled: boolean) {
  return prisma.channel.create({
    data: {
      id: `ch_${nanoid(10)}`,
      name: "c",
      type: TEST_CHANNEL_TYPE,
      config: {},
      publicId: nanoid(12),
      organizationId: auth.orgId,
      enabled,
    },
  });
}

async function createWebhook(enabled: boolean) {
  return prisma.webhook.create({
    data: {
      id: `wh_${nanoid(10)}`,
      name: "w",
      apiKeyHash: `hash_${nanoid(20)}`,
      apiKeyPrefix: "alp_test",
      publicId: nanoid(12),
      organizationId: auth.orgId,
      enabled,
    },
  });
}

beforeEach(async () => {
  await prisma.user.create({ data: { id: auth.userId, email: `${auth.userId}@example.com`, name: "Actor" } });
  auth.orgId = `org_${nanoid(10)}`;
  await prisma.organization.create({ data: { id: auth.orgId, name: "Limits org" } });
});

describe("re-enabling respects plan limits", () => {
  it("refuses to enable a channel when the enabled count is at the limit", async () => {
    for (let i = 0; i < 3; i++) await createChannel(true);
    const disabled = await createChannel(false);

    expect(
      await updateChannel(disabled.id, { name: "c", config: {}, enabled: true }),
    ).toEqual({ ok: false, error: expect.stringMatching(/Channel limit reached/) });

    // Below the limit (one enabled channel disabled) it goes through.
    const [first] = await prisma.channel.findMany({ where: { organizationId: auth.orgId, enabled: true } });
    await prisma.channel.update({ where: { id: first.id }, data: { enabled: false } });
    await updateChannel(disabled.id, { name: "c", config: {}, enabled: true });
    expect((await prisma.channel.findUniqueOrThrow({ where: { id: disabled.id } })).enabled).toBe(true);
  });

  it("refuses to enable a webhook when the enabled count is at the limit", async () => {
    for (let i = 0; i < 3; i++) await createWebhook(true);
    const disabled = await createWebhook(false);

    expect(
      await updateWebhook(disabled.id, { name: "w", enabled: true, requireAuth: true, extractMode: "auto", channelIds: [] }),
    ).toEqual({ ok: false, error: expect.stringMatching(/Webhook limit reached/) });
  });
});

describe("parallel re-enabling respects plan limits", () => {
  it("enables only as many channels as the plan has room for", async () => {
    for (let i = 0; i < 2; i++) await createChannel(true);
    const disabled = await Promise.all(Array.from({ length: 4 }, () => createChannel(false)));
    await getOrgLimits(auth.orgId); // the subscription row exists before the race

    const results = await Promise.all(
      disabled.map((c) => updateChannel(c.id, { name: "c", config: {}, enabled: true })),
    );

    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(await prisma.channel.count({ where: { organizationId: auth.orgId, enabled: true } })).toBe(3);
  });

  it("enables only as many webhooks as the plan has room for", async () => {
    for (let i = 0; i < 2; i++) await createWebhook(true);
    const disabled = await Promise.all(Array.from({ length: 4 }, () => createWebhook(false)));
    await getOrgLimits(auth.orgId);

    const results = await Promise.all(
      disabled.map((w) =>
        updateWebhook(w.id, { name: "w", enabled: true, requireAuth: true, extractMode: "auto", channelIds: [] }),
      ),
    );

    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(await prisma.webhook.count({ where: { organizationId: auth.orgId, enabled: true } })).toBe(3);
  });
});

describe("creating respects plan limits under parallel requests", () => {
  it("lets exactly the limit through when creates race", async () => {
    const create = () =>
      withinChannelLimit(auth.orgId, (tx) =>
        tx.channel.create({
          data: {
            id: `ch_${nanoid(10)}`,
            name: "c",
            type: TEST_CHANNEL_TYPE,
            config: {},
            publicId: nanoid(12),
            organizationId: auth.orgId,
          },
        }),
      );
    // First one alone, so the project's subscription row exists before the race.
    await create();

    const results = await Promise.allSettled(Array.from({ length: 6 }, create));

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(2);
    for (const r of results) {
      if (r.status === "rejected") expect(r.reason).toBeInstanceOf(UserError);
    }
    expect(await prisma.channel.count({ where: { organizationId: auth.orgId } })).toBe(3);
  });
});
