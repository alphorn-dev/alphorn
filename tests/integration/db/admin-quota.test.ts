import { beforeEach, describe, expect, it, vi } from "vitest";
import { nanoid } from "nanoid";
import { prisma } from "@/lib/db";

const mocks = vi.hoisted(() => ({ billing: true }));
vi.mock("@/lib/billing/paddle", () => ({ isBillingEnabled: () => mocks.billing }));

import { getProjectsNearLimit } from "@/lib/admin/quota";

const HOUR_MS = 3_600_000;
const thisHour = () => new Date(Math.floor(Date.now() / HOUR_MS) * HOUR_MS);

// The subscription row comes from the Organization insert trigger.
async function project(
  name: string,
  used: number,
  sub: Partial<{
    plan: string;
    purchasedPacks: number;
    overrideMessageLimit: number;
    currentPeriodStart: Date;
    currentPeriodEnd: Date;
  }> = {},
) {
  const id = `org_${nanoid(10)}`;
  await prisma.organization.create({ data: { id, name } });
  if (Object.keys(sub).length > 0) await prisma.subscription.update({ where: { organizationId: id }, data: sub });
  if (used > 0) await prisma.usageCounter.create({ data: { organizationId: id, hour: thisHour(), count: used } });
  return id;
}

const names = async () => (await getProjectsNearLimit()).map((p) => p.name);

beforeEach(() => {
  mocks.billing = true;
});

describe("getProjectsNearLimit", () => {
  it("lists projects at 80 % and above, highest share first", async () => {
    await project("at79", 2370);
    const at80 = await project("at80", 2400);
    await project("at120", 3600);

    const rows = await getProjectsNearLimit();
    expect(rows.map((r) => r.name)).toEqual(["at120", "at80"]);
    expect(rows[1]).toMatchObject({ id: at80, plan: "free", used: 2400, limit: 3000, ratio: 0.8 });
  });

  it("uses the override limit and leaves out unlimited projects", async () => {
    await project("override-near", 90, { overrideMessageLimit: 100 });
    await project("override-far", 70, { overrideMessageLimit: 100 });
    await project("override-raised", 2900, { overrideMessageLimit: 10_000 });
    await project("unlimited", 50_000, { overrideMessageLimit: -1 });

    expect(await names()).toEqual(["override-near"]);
  });

  it("counts purchased message packs into the limit", async () => {
    await project("pro-1-pack", 30_000, { plan: "pro", purchasedPacks: 1 }); // 30k of 35k
    await project("pro-2-packs", 30_000, { plan: "pro", purchasedPacks: 2 }); // 30k of 45k
    await project("pro-no-pack", 30_000, { plan: "pro" }); // 30k of 25k

    const rows = await getProjectsNearLimit();
    expect(rows.map((r) => [r.name, r.limit])).toEqual([
      ["pro-no-pack", 25_000],
      ["pro-1-pack", 35_000],
    ]);
  });

  it("counts only the current period", async () => {
    const id = await project("old-usage", 2000);
    // Before the calendar month started, but inside the candidate window.
    const now = new Date();
    const before = new Date(now.getFullYear(), now.getMonth(), 1);
    await prisma.usageCounter.create({
      data: { organizationId: id, hour: new Date(Math.floor(before.getTime() / HOUR_MS) * HOUR_MS - 2 * HOUR_MS), count: 2000 },
    });

    // A Paddle period that started three days ago: usage before it does not count either.
    const start = new Date(Date.now() - 3 * 24 * HOUR_MS);
    const end = new Date(Date.now() + 27 * 24 * HOUR_MS);
    const paid = await project("paid", 15_000, { plan: "pro", currentPeriodStart: start, currentPeriodEnd: end });
    await prisma.usageCounter.create({
      data: { organizationId: paid, hour: new Date(thisHour().getTime() - 5 * 24 * HOUR_MS), count: 20_000 },
    });
    const paidNear = await project("paid-near", 24_000, { plan: "pro", currentPeriodStart: start, currentPeriodEnd: end });

    const rows = await getProjectsNearLimit();
    expect(rows.map((r) => r.id)).toEqual([paidNear]);
    expect(rows[0].periodEnd).toEqual(end);
  });

  it("finds a past_due project whose Paddle period started more than 32 days ago", async () => {
    // Paddle is still retrying the payment: the period (and its usage) runs on past its end.
    const start = new Date(Date.now() - 40 * 24 * HOUR_MS);
    const id = await project("past-due", 0, {
      plan: "pro",
      currentPeriodStart: start,
      currentPeriodEnd: new Date(Date.now() - 10 * 24 * HOUR_MS),
    });
    await prisma.subscription.update({ where: { organizationId: id }, data: { status: "past_due" } });
    await prisma.usageCounter.create({
      data: { organizationId: id, hour: new Date(thisHour().getTime() - 35 * 24 * HOUR_MS), count: 24_000 },
    });

    const rows = await getProjectsNearLimit();
    expect(rows.map((r) => [r.id, r.plan, r.used, r.limit])).toEqual([[id, "pro", 24_000, 25_000]]);
  });

  it("returns nothing when billing is disabled", async () => {
    await project("over", 5000);
    mocks.billing = false;
    expect(await getProjectsNearLimit()).toEqual([]);
  });
});
