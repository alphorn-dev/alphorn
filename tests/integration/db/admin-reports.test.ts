import { beforeEach, describe, expect, it, vi } from "vitest";
import { nanoid } from "nanoid";
import { prisma } from "@/lib/db";

const mocks = vi.hoisted(() => ({ billing: false }));
vi.mock("@/lib/billing/paddle", () => ({ isBillingEnabled: () => mocks.billing }));

import { bucketKeys, getAdminReports, reportRangeSchema } from "@/lib/admin/reports";

// A Wednesday. Buckets: 30d from 2026-11-17, 90d from Monday 2026-09-21, 12m from 2026-01-01.
const NOW = new Date("2026-12-16T12:00:00Z");
const at = (iso: string) => new Date(`${iso}Z`);
const SECRET = "SECRET-channel-token";

async function webhook(organizationId: string, createdAt: Date, deletedAt: Date | null = null) {
  return prisma.webhook.create({
    data: {
      id: `wh_${nanoid(8)}`,
      name: "Hook",
      apiKeyHash: nanoid(),
      apiKeyPrefix: "alp_test",
      publicId: nanoid(12),
      organizationId,
      createdAt,
      deletedAt,
    },
  });
}

async function seed() {
  await prisma.user.create({
    data: { id: "usr_a", name: "A", email: "a@example.test", twoFactorEnabled: true, createdAt: at("2026-12-16T01:00:00") },
  });
  await prisma.user.create({ data: { id: "usr_b", name: "B", email: "b@example.test", createdAt: at("2026-12-01T10:00:00") } });
  await prisma.user.create({ data: { id: "usr_c", name: "C", email: "c@example.test", createdAt: at("2025-06-01T00:00:00") } });
  // Passkey only: a second factor too. usr_a has both and counts once.
  await prisma.user.create({ data: { id: "usr_d", name: "D", email: "d@example.test", createdAt: at("2025-07-01T00:00:00") } });
  for (const userId of ["usr_a", "usr_d"]) {
    await prisma.passkey.create({
      data: { id: `pk_${userId}`, userId, publicKey: "pk", credentialID: `cred_${userId}`, counter: 0, deviceType: "singleDevice", backedUp: false },
    });
  }

  const org1 = await prisma.organization.create({ data: { id: "org_1", name: "One", createdAt: at("2026-12-15T08:00:00") } });
  const org2 = await prisma.organization.create({ data: { id: "org_2", name: "Two", createdAt: at("2026-03-10T08:00:00") } });

  const wh = await webhook(org1.id, at("2026-12-15T09:00:00"));
  await webhook(org1.id, at("2026-12-15T09:00:00"), NOW);
  const channel = await prisma.channel.create({
    data: {
      id: "ch_1",
      name: "Chan",
      type: "slack",
      config: { token: SECRET },
      publicId: nanoid(12),
      organizationId: org1.id,
      createdAt: at("2026-12-15T10:00:00"),
    },
  });
  await prisma.channel.create({
    data: {
      id: "ch_2",
      name: "Gone",
      type: "discord",
      config: {},
      publicId: nanoid(12),
      organizationId: org1.id,
      createdAt: at("2026-12-15T10:00:00"),
      deletedAt: NOW,
    },
  });

  const message = await prisma.message.create({ data: { webhookId: wh.id, organizationId: org1.id, message: "SECRET-body" } });
  for (const [status, createdAt] of [
    ["DELIVERED", "2026-12-16T02:00:00"],
    ["FAILED", "2026-12-10T00:00:00"],
    ["PENDING", "2026-10-01T00:00:00"],
  ] as const) {
    await prisma.delivery.create({ data: { messageId: message.id, channelId: channel.id, status, createdAt: at(createdAt) } });
  }

  for (const [organizationId, hour, count] of [
    [org1.id, "2026-12-16T00:00:00", 5],
    [org1.id, "2026-11-20T13:00:00", 3],
    [org2.id, "2026-12-02T07:00:00", 10],
    [org2.id, "2026-05-05T00:00:00", 100],
  ] as const) {
    await prisma.usageCounter.create({ data: { organizationId, hour: at(hour), count } });
  }

  await prisma.subscription.upsert({
    where: { organizationId: org1.id },
    create: { organizationId: org1.id, plan: "pro" },
    update: { plan: "pro" },
  });
  await prisma.subscriptionEvent.create({
    data: { organizationId: org1.id, type: "created", toPlan: "pro", occurredAt: at("2026-12-15T00:00:00") },
  });
}

const point = <T extends { date: string }>(series: T[], date: string) => series.find((p) => p.date === date);

beforeEach(() => {
  mocks.billing = false;
});

describe("admin reports", () => {
  it("falls back to 90d for a missing or unknown range", () => {
    expect(reportRangeSchema.parse("30d")).toBe("30d");
    expect(reportRangeSchema.parse("12m")).toBe("12m");
    for (const bad of [undefined, "", "7d", "90D", ["30d", "12m"], "day'); DROP TABLE x;--"]) {
      expect(reportRangeSchema.parse(bad)).toBe("90d");
    }
  });

  it("builds UTC buckets: 30 days, 13 Monday weeks, 12 months", () => {
    const days = bucketKeys("30d", NOW);
    expect(days).toHaveLength(30);
    expect([days[0], days.at(-1)]).toEqual(["2026-11-17", "2026-12-16"]);

    const weeks = bucketKeys("90d", NOW);
    expect(weeks).toHaveLength(13);
    expect([weeks[0], weeks.at(-1)]).toEqual(["2026-09-21", "2026-12-14"]);
    for (const w of weeks) expect(new Date(`${w}T00:00:00Z`).getUTCDay()).toBe(1);

    const months = bucketKeys("12m", NOW);
    expect(months).toHaveLength(12);
    expect([months[0], months.at(-1)]).toEqual(["2026-01-01", "2026-12-01"]);

    // Just after midnight UTC is already the new day, whatever the server's zone.
    expect(bucketKeys("30d", at("2026-12-17T00:30:00")).at(-1)).toBe("2026-12-17");
  });

  it("counts totals without soft-deleted webhooks and channels", async () => {
    await seed();
    const r = await getAdminReports("30d", NOW);

    expect(r.totals).toEqual({
      users: 4,
      newUsers: 2, // usr_a and usr_b; usr_c and usr_d signed up before the range
      usersWithTwoFactor: 2, // usr_a (authenticator app and passkey), usr_d (passkey)
      projects: 2,
      webhooks: 1,
      channels: 1,
      messages: 18,
      deliveries: 2,
    });
    expect(r.channelsByType).toEqual([{ name: "slack", count: 1 }]);
    expect(r.webhooksByExtraction).toEqual([{ name: "auto: detect", count: 1 }]);
    expect(r.projectsByWebhookCount).toEqual([
      { name: "0", count: 1 },
      { name: "1", count: 1 },
      { name: "2-5", count: 0 },
      { name: "6-20", count: 0 },
      { name: "21+", count: 0 },
    ]);
    expect(JSON.stringify(r)).not.toContain("SECRET");
  });

  it("buckets per day for 30d and fills empty days with 0", async () => {
    await seed();
    const r = await getAdminReports("30d", NOW);
    const keys = bucketKeys("30d", NOW);

    for (const series of [r.growth, r.totalUsers, r.messages, r.deliveries]) {
      expect(series.map((p) => p.date)).toEqual(keys);
    }
    expect(point(r.growth, "2026-12-15")).toEqual({ date: "2026-12-15", users: 0, projects: 1, webhooks: 2, channels: 2 });
    expect(point(r.growth, "2026-11-18")).toEqual({ date: "2026-11-18", users: 0, projects: 0, webhooks: 0, channels: 0 });
    expect(r.totalUsers[0].users).toBe(2);
    expect(point(r.totalUsers, "2026-12-01")!.users).toBe(3);
    expect(r.totalUsers.at(-1)!.users).toBe(4);
    expect(point(r.messages, "2026-11-20")!.count).toBe(3);
    expect(point(r.messages, "2026-12-02")!.count).toBe(10);
    expect(point(r.messages, "2026-11-21")!.count).toBe(0);
    expect(point(r.deliveries, "2026-12-16")).toEqual({ date: "2026-12-16", delivered: 1, failed: 0, other: 0 });
    expect(point(r.deliveries, "2026-12-10")).toEqual({ date: "2026-12-10", delivered: 0, failed: 1, other: 0 });
  });

  it("buckets per Monday week for 90d", async () => {
    await seed();
    const r = await getAdminReports("90d", NOW);

    expect(r.messages.map((p) => p.date)).toEqual(bucketKeys("90d", NOW));
    expect(point(r.deliveries, "2026-09-28")).toEqual({ date: "2026-09-28", delivered: 0, failed: 0, other: 1 });
    expect(point(r.deliveries, "2026-12-07")!.failed).toBe(1);
    expect(point(r.deliveries, "2026-12-14")!.delivered).toBe(1);
    expect(point(r.deliveries, "2026-10-05")).toEqual({ date: "2026-10-05", delivered: 0, failed: 0, other: 0 });
    expect(point(r.growth, "2026-11-30")!.users).toBe(1);
    expect(point(r.growth, "2026-12-14")!.users).toBe(1);
    expect(point(r.messages, "2026-11-30")!.count).toBe(10);
    expect(r.totals.deliveries).toBe(3);
  });

  it("buckets per month for 12m", async () => {
    await seed();
    const r = await getAdminReports("12m", NOW);

    expect(r.messages.map((p) => p.date)).toEqual(bucketKeys("12m", NOW));
    expect(point(r.messages, "2026-12-01")!.count).toBe(15);
    expect(point(r.messages, "2026-11-01")!.count).toBe(3);
    expect(point(r.messages, "2026-05-01")!.count).toBe(100);
    expect(point(r.messages, "2026-06-01")!.count).toBe(0);
    expect(point(r.growth, "2026-03-01")!.projects).toBe(1);
    expect(r.totals.messages).toBe(118);
  });

  it("orders top projects by messages in range, at most 10", async () => {
    await seed();
    expect((await getAdminReports("30d", NOW)).topProjects).toEqual([
      { id: "org_2", name: "Two", messages: 10, webhooks: 0, channels: 0 },
      { id: "org_1", name: "One", messages: 8, webhooks: 1, channels: 1 },
    ]);
    expect((await getAdminReports("12m", NOW)).topProjects.map((p) => [p.id, p.messages])).toEqual([
      ["org_2", 110],
      ["org_1", 8],
    ]);

    for (let i = 0; i < 11; i++) {
      await prisma.organization.create({ data: { id: `org_many_${i}`, name: `Many ${i}` } });
      await prisma.usageCounter.create({ data: { organizationId: `org_many_${i}`, hour: at("2026-12-10T00:00:00"), count: 20 + i } });
    }
    const top = (await getAdminReports("30d", NOW)).topProjects;
    expect(top).toHaveLength(10);
    expect(top[0]).toMatchObject({ id: "org_many_10", messages: 30 });
    expect(top.map((p) => p.messages)).toEqual([...top.map((p) => p.messages)].sort((a, b) => b - a));
  });

  it("has billing sections only when billing is enabled", async () => {
    await seed();
    expect((await getAdminReports("30d", NOW)).billing).toBeNull();

    // Effectively free: a cancelled Paddle subscription past its period end, a manual plan past its end date.
    await prisma.organization.create({ data: { id: "org_cancelled", name: "Cancelled" } });
    await prisma.subscription.update({
      where: { organizationId: "org_cancelled" },
      data: { plan: "pro", status: "cancelled", paddleSubscriptionId: "sub_cancelled", currentPeriodEnd: at("2026-01-01T00:00:00") },
    });
    await prisma.organization.create({ data: { id: "org_expired", name: "Expired" } });
    await prisma.subscription.update({
      where: { organizationId: "org_expired" },
      data: { plan: "pro", manualPlanExpiresAt: at("2026-01-01T00:00:00") },
    });

    mocks.billing = true;
    const { billing } = await getAdminReports("30d", NOW);
    expect(billing!.projectsPerPlan).toEqual([
      { name: "free", count: 3 },
      { name: "pro", count: 1 },
    ]);
    expect(billing!.events.types).toEqual(["created"]);
    expect(billing!.events.data).toHaveLength(30);
    expect(point(billing!.events.data, "2026-12-15")!.created).toBe(1);
    expect(point(billing!.events.data, "2026-12-14")!.created).toBe(0);
  });
});
