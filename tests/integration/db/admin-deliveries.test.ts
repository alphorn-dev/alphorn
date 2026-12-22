import { describe, expect, it } from "vitest";
import { nanoid } from "nanoid";
import { prisma } from "@/lib/db";
import type { DeliveryStatus } from "@/generated/prisma/client";
import { deliveryRangeSchema, getDeliveryFailures } from "@/lib/admin/deliveries";

const NOW = new Date("2026-12-14T12:00:00Z");
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);
const H = 60;

async function project(name: string) {
  const org = await prisma.organization.create({ data: { id: `org_${nanoid(8)}`, name } });
  const webhook = await prisma.webhook.create({
    data: {
      id: `wh_${nanoid(8)}`,
      name: "Hook",
      apiKeyHash: nanoid(32),
      apiKeyPrefix: "alp_test",
      publicId: nanoid(12),
      organizationId: org.id,
    },
  });
  const message = await prisma.message.create({
    data: { webhookId: webhook.id, organizationId: org.id, title: "SECRET-title", message: "SECRET-body" },
  });
  return { org, messageId: message.id };
}

async function channel(orgId: string, name: string, type: string, deletedAt: Date | null = null) {
  return prisma.channel.create({
    data: {
      id: `ch_${nanoid(8)}`,
      name,
      type,
      config: { token: "SECRET-token" },
      publicId: nanoid(12),
      organizationId: orgId,
      deletedAt,
    },
  });
}

async function deliveries(messageId: string, channelId: string, status: DeliveryStatus, minutesAgo: number[]) {
  for (const m of minutesAgo) {
    await prisma.delivery.create({
      data: { messageId, channelId, status, createdAt: ago(m), lastError: "SECRET-provider-response" },
    });
  }
}

async function seed() {
  const a = await project("Alpha");
  const b = await project("Beta");
  const slackA = await channel(a.org.id, "Alerts", "slack");
  const discordA = await channel(a.org.id, "Ops", "discord");
  const slackB = await channel(b.org.id, "Old slack", "slack", ago(30));
  const okB = await channel(b.org.id, "Healthy", "telegram");

  // Inside 24h: slackA 3 failed of 5, discordA 1 failed of 2, slackB (deleted) 2 failed of 2.
  await deliveries(a.messageId, slackA.id, "FAILED", [10, 60, 5 * H]);
  await deliveries(a.messageId, slackA.id, "DELIVERED", [20, 30]);
  await deliveries(a.messageId, discordA.id, "FAILED", [2 * H]);
  await deliveries(a.messageId, discordA.id, "DELIVERED", [3 * H]);
  await deliveries(b.messageId, slackB.id, "FAILED", [40, 50]);
  await deliveries(b.messageId, okB.id, "DELIVERED", [5, 6, 7]);
  // Stuck: pending/processing older than 15 min. The 5-minute-old pending row is not.
  await deliveries(b.messageId, okB.id, "PENDING", [20, 5]);
  await deliveries(b.messageId, okB.id, "PROCESSING", [30]);
  await deliveries(b.messageId, okB.id, "STALE", [100]);
  // Between 24h and 7d: only in the 7d range.
  await deliveries(b.messageId, okB.id, "FAILED", [3 * 24 * H, 4 * 24 * H]);
  await deliveries(a.messageId, slackA.id, "DELIVERED", [2 * 24 * H]);
  await deliveries(a.messageId, slackA.id, "PENDING", [2 * 24 * H]);
  // Older than 7d: never counted.
  await deliveries(a.messageId, slackA.id, "FAILED", [8 * 24 * H]);
  await deliveries(a.messageId, discordA.id, "DELIVERED", [10 * 24 * H]);

  return { a, b, slackA, discordA, slackB, okB };
}

describe("admin delivery failures", () => {
  it("falls back to 24h for missing or invalid ranges", () => {
    expect(deliveryRangeSchema.parse(undefined)).toBe("24h");
    expect(deliveryRangeSchema.parse("30d")).toBe("24h");
    expect(deliveryRangeSchema.parse("7d")).toBe("7d");
  });

  it("24h: summary, failing channels with totals, deleted channels marked, per-type sums", async () => {
    const { a, b, slackA, discordA, slackB } = await seed();
    const r = await getDeliveryFailures("24h", NOW);

    expect(r.summary).toEqual({ total: 16, delivered: 6, failed: 6, stale: 1, stuck: 2 });
    expect(r.byChannel).toEqual([
      {
        channelId: slackA.id,
        name: "Alerts",
        type: "slack",
        deleted: false,
        projectId: a.org.id,
        projectName: "Alpha",
        failed: 3,
        total: 5,
        lastFailure: ago(10),
      },
      {
        channelId: slackB.id,
        name: "Old slack",
        type: "slack",
        deleted: true,
        projectId: b.org.id,
        projectName: "Beta",
        failed: 2,
        total: 2,
        lastFailure: ago(40),
      },
      {
        channelId: discordA.id,
        name: "Ops",
        type: "discord",
        deleted: false,
        projectId: a.org.id,
        projectName: "Alpha",
        failed: 1,
        total: 2,
        lastFailure: ago(2 * H),
      },
    ]);
    expect(r.byType).toEqual([
      { type: "slack", failed: 5, total: 7, projects: 2 },
      { type: "discord", failed: 1, total: 2, projects: 1 },
    ]);
    expect(JSON.stringify(r)).not.toContain("SECRET");
  });

  it("7d: includes older failures, still nothing older than the range", async () => {
    const { b, okB, slackA } = await seed();
    const r = await getDeliveryFailures("7d", NOW);

    expect(r.summary).toEqual({ total: 20, delivered: 7, failed: 8, stale: 1, stuck: 3 });
    const ok = r.byChannel.find((c) => c.channelId === okB.id);
    expect(ok).toMatchObject({ projectId: b.org.id, failed: 2, total: 9, lastFailure: ago(3 * 24 * H) });
    expect(r.byChannel.find((c) => c.channelId === slackA.id)).toMatchObject({ failed: 3, total: 7 });
    expect(r.byType.find((t) => t.type === "telegram")).toEqual({ type: "telegram", failed: 2, total: 9, projects: 1 });
  });

  it("is empty when nothing failed in the range", async () => {
    const r = await getDeliveryFailures("24h", NOW);
    expect(r.summary).toEqual({ total: 0, delivered: 0, failed: 0, stale: 0, stuck: 0 });
    expect(r.byChannel).toEqual([]);
    expect(r.byType).toEqual([]);
  });
});
