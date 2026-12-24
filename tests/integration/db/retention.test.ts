import { afterEach, describe, expect, it, vi } from "vitest";
import { nanoid } from "nanoid";
import { prisma } from "@/lib/db";
import { deleteMessagesBefore, startAuditRetention, startRetentionSweep } from "@/worker/retention";
import { createDeliveryFixture } from "../helpers/factories";

async function seedOrgWithMessages(ages: number[]) {
  const orgId = `org_${nanoid(10)}`;
  await prisma.organization.create({ data: { id: orgId, name: "Retention Org" } });
  const webhook = await prisma.webhook.create({
    data: {
      id: `wh_${nanoid(10)}`,
      name: "Retention webhook",
      apiKeyHash: `hash_${nanoid(20)}`,
      apiKeyPrefix: "alp_test",
      publicId: nanoid(12),
      organizationId: orgId,
    },
  });
  const day = 24 * 60 * 60 * 1000;
  await prisma.message.createMany({
    data: ages.map((days) => ({
      webhookId: webhook.id,
      organizationId: orgId,
      message: "m",
      createdAt: new Date(Date.now() - days * day),
    })),
  });
  return { orgId, webhookId: webhook.id };
}

describe("deleteMessagesBefore", () => {
  it("deletes only the given orgs' messages older than the cutoff", async () => {
    const a = await seedOrgWithMessages([10, 9, 8, 1]);
    const b = await seedOrgWithMessages([10]);
    const cutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);

    expect(await deleteMessagesBefore([a.orgId], cutoff)).toBe(3);
    expect(await prisma.message.count({ where: { webhookId: a.webhookId } })).toBe(1);
    expect(await prisma.message.count({ where: { webhookId: b.webhookId } })).toBe(1);
  });

  it("keeps going across batches", async () => {
    const a = await seedOrgWithMessages(Array.from({ length: 2500 }, () => 30));
    expect(await deleteMessagesBefore([a.orgId], new Date())).toBe(2500);
    expect(await prisma.message.count({ where: { webhookId: a.webhookId } })).toBe(0);
  });
});

describe("startAuditRetention: expired rows", () => {
  afterEach(() => vi.useRealTimers());

  const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000);

  async function runSweep() {
    // Keep the hourly interval from firing; only the immediate run matters here.
    vi.useFakeTimers({ toFake: ["setInterval"] });
    startAuditRetention();
  }

  it("deletes long expired sessions and invite links, old Paddle events and usage counters", async () => {
    const { orgId } = await seedOrgWithMessages([1000]);
    const userId = `usr_${nanoid(10)}`;
    await prisma.user.create({ data: { id: userId, name: "U", email: `${userId}@example.com` } });
    await prisma.session.createMany({
      data: [
        { id: "s-old", token: nanoid(), userId, expiresAt: daysAgo(8), updatedAt: new Date() },
        { id: "s-recent", token: nanoid(), userId, expiresAt: daysAgo(6), updatedAt: new Date() },
        { id: "s-live", token: nanoid(), userId, expiresAt: daysAgo(-1), updatedAt: new Date() },
      ],
    });
    await prisma.verification.createMany({
      data: [
        { id: "v-old", identifier: "v", value: "v", expiresAt: daysAgo(2) },
        { id: "v-live", identifier: "v", value: "v", expiresAt: daysAgo(-1) },
      ],
    });
    const link = { organizationId: orgId, createdByUserId: userId };
    await prisma.inviteLink.createMany({
      data: [
        { ...link, id: "l-old", token: nanoid(), expiresAt: daysAgo(91) },
        { ...link, id: "l-old-used", token: nanoid(), expiresAt: daysAgo(91), usedAt: daysAgo(95) },
        { ...link, id: "l-recent-used", token: nanoid(), expiresAt: daysAgo(89), usedAt: daysAgo(95) },
        { ...link, id: "l-live", token: nanoid(), expiresAt: daysAgo(-1) },
      ],
    });
    await prisma.paddleEvent.createMany({
      data: [
        { id: "evt_old", type: "t", createdAt: daysAgo(401), processedAt: daysAgo(401) },
        { id: "evt_recent", type: "t", createdAt: daysAgo(399), processedAt: daysAgo(399) },
      ],
    });
    // More than one batch of counters: self-hosted instances never deleted them before.
    await prisma.usageCounter.createMany({
      data: [
        ...Array.from({ length: 1500 }, (_, i) => ({ organizationId: orgId, hour: new Date(daysAgo(401).getTime() - i * 3_600_000), count: 1 })),
        { organizationId: orgId, hour: daysAgo(399), count: 1 },
      ],
    });

    await runSweep();
    await vi.waitFor(async () => {
      expect(await prisma.session.findMany({ select: { id: true }, orderBy: { id: "asc" } })).toEqual([{ id: "s-live" }, { id: "s-recent" }]);
      expect(await prisma.verification.findMany({ select: { id: true } })).toEqual([{ id: "v-live" }]);
      expect(await prisma.inviteLink.findMany({ select: { id: true }, orderBy: { id: "asc" } })).toEqual([{ id: "l-live" }, { id: "l-recent-used" }]);
      expect(await prisma.paddleEvent.findMany({ select: { id: true } })).toEqual([{ id: "evt_recent" }]);
      expect(await prisma.usageCounter.count()).toBe(1);
    }, 5000);
    // Self-hosted keeps messages forever: this sweep never touches them.
    expect(await prisma.message.count()).toBe(1);
  });

  it("deletes webhooks and channels long after their soft delete, only without history", async () => {
    const old = await createDeliveryFixture(); // has a message and a delivery
    const org = { organizationId: old.organizationId };
    const add = async (id: string, deletedAt: Date | null) => {
      await prisma.webhook.create({
        data: { id, ...org, name: id, apiKeyHash: nanoid(), apiKeyPrefix: "alp_test", publicId: nanoid(12), deletedAt },
      });
      await prisma.channel.create({ data: { id, ...org, name: id, type: "ntfy", config: {}, publicId: nanoid(12), deletedAt } });
    };
    await add("old", daysAgo(401));
    await add("recent", daysAgo(399));
    await add("active", null);
    await prisma.webhook.update({ where: { id: old.webhookId }, data: { deletedAt: daysAgo(401) } });
    await prisma.channel.update({ where: { id: old.channelId }, data: { deletedAt: daysAgo(401) } });

    await runSweep();
    await vi.waitFor(async () => {
      expect((await prisma.webhook.findMany()).map((w) => w.id).sort()).toEqual(["active", "recent", old.webhookId].sort());
      expect((await prisma.channel.findMany()).map((c) => c.id).sort()).toEqual(["active", "recent", old.channelId].sort());
    }, 5000);
    expect(await prisma.delivery.count()).toBe(1);
  });
});

describe("startRetentionSweep: self-hosted", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  function run(days: string) {
    vi.stubEnv("PADDLE_API_KEY", undefined);
    vi.stubEnv("MESSAGE_RETENTION_DAYS", days);
    vi.useFakeTimers({ toFake: ["setInterval"] });
    startRetentionSweep();
  }

  it("deletes messages older than MESSAGE_RETENTION_DAYS in every project, but no usage counters", async () => {
    const a = await seedOrgWithMessages([91, 89]);
    const b = await seedOrgWithMessages([400]);
    const hour = new Date(Date.now() - 100 * 24 * 60 * 60 * 1000);
    await prisma.usageCounter.create({ data: { organizationId: a.orgId, hour, count: 5 } });
    run("90");
    await vi.waitFor(async () => expect(await prisma.message.count({ where: { webhookId: b.webhookId } })).toBe(0));
    expect(await prisma.message.count({ where: { webhookId: a.webhookId } })).toBe(1);
    expect(await prisma.usageCounter.count({ where: { organizationId: a.orgId, hour } })).toBe(1);
  });

  it.each(["", "0", "-1", "1.5", "abc", "90d"])("keeps everything for %j", async (days) => {
    const a = await seedOrgWithMessages([5000]);
    run(days);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await prisma.message.count({ where: { webhookId: a.webhookId } })).toBe(1);
  });
});
