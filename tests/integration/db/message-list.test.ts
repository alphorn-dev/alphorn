import { nanoid } from "nanoid";
import { beforeEach, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db";

const auth = vi.hoisted(() => ({ orgId: "" }));
vi.mock("@/lib/auth/server", () => ({
  requireSession: async () => ({ session: { activeOrganizationId: auth.orgId } }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { getAllTagsForOrg, getDashboardStats, getMessagesForOrg } from "@/app/(dashboard)/messages/actions";

const DAY = 86_400_000;

async function seed(messages: { tags?: string[]; daysAgo?: number }[]) {
  const organizationId = `org_${nanoid(8)}`;
  const webhookId = `wh_${nanoid(8)}`;
  await prisma.organization.create({ data: { id: organizationId, name: "List test" } });
  await prisma.webhook.create({
    data: { id: webhookId, name: "Hook", apiKeyHash: nanoid(32), apiKeyPrefix: "alp_test", publicId: nanoid(12), organizationId },
  });
  await prisma.message.createMany({
    data: messages.map(({ tags = [], daysAgo = 0 }) => ({
      organizationId,
      webhookId,
      message: "m",
      tags,
      createdAt: new Date(Date.now() - daysAgo * DAY),
    })),
  });
  return organizationId;
}

beforeEach(async () => {
  await seed([{ tags: ["other-project"] }]);
});

it("counts at most 10,000 matches and says that there are more", async () => {
  auth.orgId = await seed(Array.from({ length: 10_001 }, () => ({})));
  expect(await getMessagesForOrg({ page: "9999" })).toMatchObject({ total: 10_000, totalCapped: true, page: 400 });

  auth.orgId = await seed([{}, {}]);
  expect(await getMessagesForOrg()).toMatchObject({ total: 2, totalCapped: false });
});

it("offers the 200 most used recent tags of the project, sorted by name", async () => {
  auth.orgId = await seed([
    ...Array.from({ length: 250 }, (_, i) => ({ tags: [`id-${String(i).padStart(3, "0")}`] })),
    { tags: ["zebra"] },
    { tags: ["zebra"] },
    { tags: ["old"], daysAgo: 40 },
  ]);
  const tags = await getAllTagsForOrg();
  expect(tags).toHaveLength(200);
  expect(tags.at(-1)).toBe("zebra");
  expect(tags).not.toContain("old");
  expect(tags).not.toContain("other-project");
});

it("the dashboard counts 30 days, but its recent messages reach back further", async () => {
  auth.orgId = await seed([{}, { daysAgo: 29 }, { daysAgo: 40 }]);
  const stats = await getDashboardStats();
  expect(stats.totalMessages).toBe(2);
  expect(stats.recentMessages).toHaveLength(3);
  // The card links to the same set of messages.
  expect((await getMessagesForOrg({ from: stats.from })).total).toBe(2);
});
