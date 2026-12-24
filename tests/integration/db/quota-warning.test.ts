import { beforeEach, describe, expect, it, vi } from "vitest";
import { nanoid } from "nanoid";
import { prisma } from "@/lib/db";

const mocks = vi.hoisted(() => ({ sendMail: vi.fn() }));
vi.mock("@/lib/billing/paddle", () => ({ isBillingEnabled: () => true }));
vi.mock("@/lib/email/mailer", () => ({ isMailerConfigured: () => true, sendMail: mocks.sendMail }));

import { sendQuotaWarnings } from "@/worker/quota-warning";

const HOUR_MS = 3_600_000;
const hour = new Date(Math.floor(Date.now() / HOUR_MS) * HOUR_MS);

async function project(used: number) {
  const id = `org_${nanoid(10)}`;
  await prisma.organization.create({ data: { id, name: "Shop <b>" } });
  const people = [
    ["owner", {}],
    ["admin", {}],
    ["member", {}],
    ["admin", { emailVerified: false }],
    ["admin", { disabledAt: new Date() }],
  ] as const;
  const emails: string[] = [];
  for (const [role, extra] of people) {
    const userId = nanoid(10);
    const email = `${userId}@example.com`.toLowerCase();
    emails.push(email);
    await prisma.user.create({ data: { id: userId, name: role, email, emailVerified: true, ...extra } });
    await prisma.member.create({ data: { id: nanoid(10), organizationId: id, userId, role } });
  }
  await prisma.usageCounter.create({ data: { organizationId: id, hour, count: used } });
  return { id, emails };
}

const setUsed = (organizationId: string, count: number) =>
  prisma.usageCounter.update({ where: { organizationId_hour: { organizationId, hour } }, data: { count } });
const subjects = () => mocks.sendMail.mock.calls.map((c) => c[1] as string);

beforeEach(async () => {
  mocks.sendMail.mockReset().mockResolvedValue("id");
  await prisma.rateLimit.deleteMany();
});

describe("sendQuotaWarnings", () => {
  it("mails verified owners and admins once at 80 % and once at 100 %", async () => {
    const { id, emails } = await project(2399); // free plan: 3000
    await sendQuotaWarnings();
    expect(mocks.sendMail).not.toHaveBeenCalled();

    await setUsed(id, 2400);
    // Two worker instances at once, then a later run without the claim.
    await Promise.all([sendQuotaWarnings(), sendQuotaWarnings()]);
    await prisma.rateLimit.deleteMany();
    await sendQuotaWarnings();
    expect(mocks.sendMail.mock.calls.map((c) => c[0]).sort()).toEqual([emails[0], emails[1]].sort());
    expect(subjects()[0]).toContain("80%");
    expect(mocks.sendMail.mock.calls[0][2]).toContain("Shop &lt;b&gt;");

    await setUsed(id, 3000);
    await sendQuotaWarnings();
    await prisma.rateLimit.deleteMany();
    await sendQuotaWarnings();
    expect(subjects()).toHaveLength(4);
    expect(subjects()[3]).toContain("reached");
    expect(await prisma.auditLog.count({ where: { organizationId: id, action: "billing.quota_warning" } })).toBe(2);
  });

  it("warns again after the limit was raised", async () => {
    const { id } = await project(3000);
    await sendQuotaWarnings();
    await prisma.subscription.update({ where: { organizationId: id }, data: { overrideMessageLimit: 3500 } });
    await sendQuotaWarnings();
    expect(subjects().map((s) => s.includes("reached"))).toEqual([true, true, false, false]);
  });

  it("tries again later when no mail went out", async () => {
    const { id } = await project(2500);
    mocks.sendMail.mockRejectedValue(new Error("down"));
    await sendQuotaWarnings();
    expect(await prisma.auditLog.count({ where: { organizationId: id } })).toBe(0);
    mocks.sendMail.mockReset().mockResolvedValue("id");
    await prisma.rateLimit.deleteMany(); // the claim ran out
    await sendQuotaWarnings();
    expect(mocks.sendMail).toHaveBeenCalledTimes(2);
  });

  it("warns again in a new period, even when it started before the last warning", async () => {
    const { id } = await project(3000);
    await sendQuotaWarnings();
    await prisma.rateLimit.deleteMany();
    // A Paddle period that has ended: usage now counts from the start of the month.
    const row = await prisma.auditLog.findFirstOrThrow({ where: { organizationId: id } });
    await prisma.auditLog.update({
      where: { id: row.id },
      data: { metadata: { ...(row.metadata as object), periodStart: "2020-01-15T00:00:00.000Z" } },
    });
    await sendQuotaWarnings();
    expect(mocks.sendMail).toHaveBeenCalledTimes(4);
  });
});
