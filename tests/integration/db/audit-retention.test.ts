import { afterEach, describe, expect, it, vi } from "vitest";
import { nanoid } from "nanoid";
import { prisma } from "@/lib/db";

const billing = vi.hoisted(() => ({ enabled: true }));
vi.mock("@/lib/billing/paddle", () => ({ isBillingEnabled: () => billing.enabled }));

import { startAuditRetention } from "@/worker/retention";

const day = 24 * 60 * 60 * 1000;

describe("startAuditRetention", () => {
  afterEach(() => vi.useRealTimers());

  it.each([true, false])("deletes audit rows older than 365 days (billing enabled: %s)", async (enabled) => {
    billing.enabled = enabled;
    const orgId = `org_${nanoid(10)}`;
    await prisma.organization.create({ data: { id: orgId, name: "Audit Retention Org" } });
    await prisma.auditLog.createMany({
      data: [400, 366, 364, 1].map((days) => ({
        organizationId: orgId,
        actorType: "system",
        action: "webhook.create",
        createdAt: new Date(Date.now() - days * day),
      })),
    });

    // Keep the hourly interval from firing; only the immediate run matters here.
    vi.useFakeTimers({ toFake: ["setInterval"] });
    startAuditRetention();

    await vi.waitFor(async () => {
      expect(await prisma.auditLog.count({ where: { organizationId: orgId } })).toBe(2);
    });
  });
});

describe("operator log retention", () => {
  afterEach(() => vi.useRealTimers());

  it("deletes AdminAction rows older than 365 days in the same sweep", async () => {
    await prisma.adminAction.deleteMany(); // not truncated by setup.ts (no FK)
    await prisma.adminAction.createMany({
      data: [400, 366, 364, 1].map((days) => ({
        adminUserId: "usr_admin",
        adminEmail: "admin@example.com",
        action: "admin.user.lock",
        targetType: "user",
        targetId: "usr_target",
        createdAt: new Date(Date.now() - days * day),
      })),
    });

    vi.useFakeTimers({ toFake: ["setInterval"] });
    startAuditRetention();

    await vi.waitFor(async () => {
      expect(await prisma.adminAction.count()).toBe(2);
    });
  });
});
