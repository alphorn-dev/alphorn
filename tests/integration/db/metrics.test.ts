import { nanoid } from "nanoid";
import { expect, it, vi } from "vitest";
import { prisma } from "@/lib/db";

const auth = vi.hoisted(() => ({ orgId: "" }));
vi.mock("@/lib/auth/server", () => ({
  requireSession: async () => ({ session: { activeOrganizationId: auth.orgId } }),
}));

import { getMetrics } from "@/app/(dashboard)/metrics/actions";

const HOUR = 3_600_000;
const ago = (hours: number) => new Date(Date.now() - hours * HOUR);

async function seedProject(name: string) {
  const organizationId = `org_${nanoid(8)}`;
  await prisma.organization.create({ data: { id: organizationId, name } });
  const webhooks = [`${name}-hook-a`, `${name}-hook-b`];
  const channels = [`${name}-chan-a`, `${name}-chan-b`];
  for (const id of webhooks) {
    await prisma.webhook.create({
      data: { id, name: id, apiKeyHash: nanoid(32), apiKeyPrefix: "alp_test", publicId: nanoid(12), organizationId },
    });
  }
  for (const id of channels) {
    await prisma.channel.create({ data: { id, name: id, type: "ntfy", config: {}, publicId: nanoid(12), organizationId } });
  }
  const add = async (
    webhook: 0 | 1,
    hoursAgo: number,
    deliveries: { channel: 0 | 1; status: "DELIVERED" | "FAILED" | "PENDING" | "STALE"; attempts: number; tookMs?: number }[],
  ) => {
    const createdAt = ago(hoursAgo);
    await prisma.message.create({
      data: {
        organizationId,
        webhookId: webhooks[webhook],
        message: "m",
        createdAt,
        deliveries: {
          create: deliveries.map(({ channel, tookMs, ...d }) => ({
            ...d,
            channelId: channels[channel],
            createdAt,
            lastError: d.status === "FAILED" ? "boom" : null,
            deliveredAt: d.status === "DELIVERED" ? new Date(createdAt.getTime() + (tookMs ?? 0)) : null,
          })),
        },
      },
    });
  };
  return { organizationId, add };
}

it("sums messages, deliveries, latency and retries of the project in the range", async () => {
  const { organizationId, add } = await seedProject("mine");
  await add(0, 1, [{ channel: 0, status: "DELIVERED", attempts: 1, tookMs: 1000 }, { channel: 1, status: "FAILED", attempts: 5 }]);
  await add(0, 50, [{ channel: 0, status: "DELIVERED", attempts: 3, tookMs: 3000 }]);
  await add(1, 50, [{ channel: 0, status: "STALE", attempts: 0 }]);
  await add(1, 24 * 20, [{ channel: 1, status: "PENDING", attempts: 0 }]); // outside, but still pending
  await add(1, 24 * 20, [{ channel: 1, status: "DELIVERED", attempts: 1, tookMs: 9000 }]);
  const other = await seedProject("other");
  await other.add(0, 1, [{ channel: 0, status: "FAILED", attempts: 5 }]);

  auth.orgId = organizationId;
  const m = await getMetrics(7);

  expect(m).toMatchObject({
    totalMessages: 3,
    deliveredCount: 2,
    failedCount: 2, // the stale one too
    pendingCount: 1, // right now, whatever its age
    deliveryRate: 50,
    avgLatencyMs: 2000,
    avgRetries: 1.5, // 0, 4, 2 and 0
    topErrors: [{ error: "boom", count: 1 }],
    topWebhooks: [
      { webhookId: "mine-hook-a", webhookName: "mine-hook-a", messageCount: 2 },
      { webhookId: "mine-hook-b", webhookName: "mine-hook-b", messageCount: 1 },
    ],
    topChannels: [
      { channelId: "mine-chan-a", channelType: "ntfy", delivered: 2, failed: 1, total: 3 },
      { channelId: "mine-chan-b", channelType: "ntfy", delivered: 0, failed: 1, total: 1 },
    ],
  });
  expect(m.dailyMessages.reduce((sum, d) => sum + d.count, 0)).toBe(3);
  expect(m.dailyDeliveries.reduce((sum, d) => sum + d.delivered + d.failed, 0)).toBe(4);
  expect(m.dailyLatency.map((d) => d.avgMs).sort()).toEqual([1000, 3000]);
});

it("has no rate without finished deliveries, and counts whole UTC days", async () => {
  const { organizationId, add } = await seedProject("quiet");
  auth.orgId = organizationId;
  const firstDay = new Date(Date.now() - 7 * 24 * HOUR);
  firstDay.setUTCHours(0, 0, 0, 0);
  // The very start of the first day shown in the chart.
  await add(0, (Date.now() - firstDay.getTime() - 1000) / HOUR, [{ channel: 0, status: "PENDING", attempts: 0 }]);

  const m = await getMetrics(7);
  expect(m).toMatchObject({ totalMessages: 1, deliveryRate: null, avgRetries: null });
  expect(m.dailyMessages).toHaveLength(8);
  expect(m.dailyMessages[0]).toEqual({ date: firstDay.toISOString().slice(0, 10), count: 1 });
});
