import { beforeEach, describe, expect, it, vi } from "vitest";
import { nanoid } from "nanoid";
import { prisma } from "@/lib/db";

vi.mock("@/lib/billing/paddle", () => ({ isBillingEnabled: () => true }));

import { getOrgLimits } from "@/lib/billing/subscription";
import { expireManualPlans } from "@/worker/plan-expiry";

const HOUR = 3_600_000;
const PAST = new Date(Date.now() - HOUR);
const FUTURE = new Date(Date.now() + 24 * HOUR);

async function createOrg(sub: { plan: string; manualPlanExpiresAt: Date | null; paddleSubscriptionId?: string }) {
  const id = `org_${nanoid(10)}`;
  await prisma.organization.create({ data: { id, name: `Project ${id}` } });
  await prisma.subscription.upsert({
    where: { organizationId: id },
    create: { organizationId: id, status: "active", ...sub },
    update: { status: "active", ...sub },
  });
  return id;
}

async function createWebhooks(orgId: string, n: number) {
  for (let i = 0; i < n; i++) {
    await prisma.webhook.create({
      data: {
        id: `wh_${nanoid(10)}`,
        name: "w",
        apiKeyHash: `hash_${nanoid(20)}`,
        apiKeyPrefix: "alp_test",
        publicId: nanoid(12),
        organizationId: orgId,
        createdAt: new Date(Date.now() - (n - i) * 1000),
      },
    });
  }
}

const sub = (organizationId: string) => prisma.subscription.findUniqueOrThrow({ where: { organizationId } });

describe("expired manual plan at read time", () => {
  it("resolves to free limits before any job ran", async () => {
    const orgId = await createOrg({ plan: "business", manualPlanExpiresAt: PAST });
    expect(await getOrgLimits(orgId)).toMatchObject({ messages: 3000, webhooks: 3, channels: 3 });
  });

  it("keeps the plan until the date", async () => {
    const orgId = await createOrg({ plan: "business", manualPlanExpiresAt: FUTURE });
    expect((await getOrgLimits(orgId))?.messages).toBe(500000);
  });

  it("never applies to a Paddle-managed subscription", async () => {
    const orgId = await createOrg({ plan: "pro", manualPlanExpiresAt: PAST, paddleSubscriptionId: `sub_${nanoid(8)}` });
    expect((await getOrgLimits(orgId))?.messages).toBe(25000);
  });
});

describe("expireManualPlans", () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    await prisma.adminAction.deleteMany(); // not truncated by setup.ts (no FK)
  });

  it("downgrades once, with one transition, one audit row and enforced limits", async () => {
    const orgId = await createOrg({ plan: "business", manualPlanExpiresAt: PAST });
    await createWebhooks(orgId, 5);

    // Two worker instances at once.
    await Promise.all([expireManualPlans(), expireManualPlans()]);
    await expireManualPlans();

    expect(await sub(orgId)).toMatchObject({ plan: "free", status: "active", manualPlanExpiresAt: null });
    const events = await prisma.subscriptionEvent.findMany({ where: { organizationId: orgId } });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "plan_changed", fromPlan: "business", toPlan: "free", paddleEventId: null });

    const rows = await prisma.auditLog.findMany({ where: { organizationId: orgId } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actorType: "system",
      actorLabel: "Plan expiry",
      actorUserId: null,
      action: "subscription.plan.update",
      targetType: "project",
      targetId: orgId,
      metadata: { from: "business", to: "free", reason: "expired" },
    });
    expect(await prisma.adminAction.count()).toBe(0);

    const enabled = await prisma.webhook.findMany({ where: { organizationId: orgId, enabled: true }, orderBy: { createdAt: "asc" } });
    expect(enabled).toHaveLength(3);
  });

  it("ignores Paddle-managed rows and future dates", async () => {
    const paddle = await createOrg({ plan: "pro", manualPlanExpiresAt: PAST, paddleSubscriptionId: `sub_${nanoid(8)}` });
    const future = await createOrg({ plan: "pro", manualPlanExpiresAt: FUTURE });

    await expireManualPlans();

    expect(await sub(paddle)).toMatchObject({ plan: "pro", manualPlanExpiresAt: PAST });
    expect(await sub(future)).toMatchObject({ plan: "pro", manualPlanExpiresAt: FUTURE });
    expect(await prisma.subscriptionEvent.count()).toBe(0);
    expect(await prisma.auditLog.count()).toBe(0);
  });

  it("does not overwrite a change that lands between its read and its write", async () => {
    const orgId = await createOrg({ plan: "business", manualPlanExpiresAt: PAST });
    // An admin sets a new plan right after the job read the row.
    const findMany = prisma.subscription.findMany.bind(prisma.subscription);
    vi.spyOn(prisma.subscription, "findMany").mockImplementationOnce((async (args: Parameters<typeof findMany>[0]) => {
      const rows = await findMany(args);
      await prisma.subscription.update({ where: { organizationId: orgId }, data: { plan: "pro", manualPlanExpiresAt: FUTURE } });
      return rows;
    }) as unknown as typeof prisma.subscription.findMany);

    await expireManualPlans();

    expect(await sub(orgId)).toMatchObject({ plan: "pro", manualPlanExpiresAt: FUTURE });
    expect(await prisma.subscriptionEvent.count()).toBe(0);
    expect(await prisma.auditLog.count()).toBe(0);
  });
});
