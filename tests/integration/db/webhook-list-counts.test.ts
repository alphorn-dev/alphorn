import { nanoid } from "nanoid";
import { expect, it, vi } from "vitest";
import { prisma } from "@/lib/db";

const auth = vi.hoisted(() => ({ orgId: "" }));
vi.mock("@/lib/auth/server", () => ({
  requireSession: async () => ({ session: { activeOrganizationId: auth.orgId } }),
}));

import { getWebhooksForOrg } from "@/app/(dashboard)/webhooks/actions";

async function seedWebhook(organizationId: string, name: string, messages: number) {
  await prisma.webhook.create({
    data: {
      id: `wh_${nanoid(10)}`,
      name,
      apiKeyHash: `hash_${nanoid(20)}`,
      apiKeyPrefix: "alp_test",
      publicId: nanoid(12),
      organizationId,
      messages: { create: Array.from({ length: messages }, () => ({ organizationId, message: "m" })) },
    },
  });
}

it("lists each webhook of the project with its own message count", async () => {
  for (const id of ["org_a", "org_b"]) await prisma.organization.create({ data: { id, name: id } });
  await seedWebhook("org_a", "two", 2);
  await seedWebhook("org_a", "none", 0);
  await seedWebhook("org_b", "other", 5);
  auth.orgId = "org_a";

  const webhooks = await getWebhooksForOrg();

  expect(Object.fromEntries(webhooks.map((w) => [w.name, w._count.messages]))).toEqual({ two: 2, none: 0 });
});
