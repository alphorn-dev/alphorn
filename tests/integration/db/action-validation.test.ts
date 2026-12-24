import { nanoid } from "nanoid";
import { describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db";

const auth = vi.hoisted(() => ({ orgId: "", userId: "usr_validation" }));
vi.mock("@/lib/auth/server", () => ({
  requireAdminOrOwner: async () => ({ orgId: auth.orgId, session: { user: { id: auth.userId } } }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { createWebhook } from "@/app/(dashboard)/webhooks/actions";
import { unwrap } from "@/lib/action-result";
import { createChannel } from "@/app/(dashboard)/channels/actions";

async function org() {
  await prisma.user.upsert({
    where: { id: auth.userId },
    update: {},
    create: { id: auth.userId, email: `${auth.userId}@example.com`, name: "Actor" },
  });
  auth.orgId = `org_${nanoid(10)}`;
  await prisma.organization.create({ data: { id: auth.orgId, name: "Validation org" } });
}

describe("server action input validation", () => {
  it("rejects over-long webhook and channel names", async () => {
    await org();
    expect((await createWebhook({ name: "x".repeat(101), channelIds: [] })).ok).toBe(false);
    expect((await createWebhook({ name: "  ", channelIds: [] })).ok).toBe(false);
    expect(
      (await createChannel({ name: "x".repeat(101), type: "ntfy", config: { url: "https://ntfy.sh", topic: "t" } })).ok,
    ).toBe(false);
    expect(await prisma.webhook.count({ where: { organizationId: auth.orgId } })).toBe(0);
  });

  it("stores the parsed filter, not extra keys sent by the client", async () => {
    await org();
    const channelId = `ch_${nanoid(10)}`;
    await prisma.channel.create({
      data: { id: channelId, name: "c", type: "ntfy", config: {}, publicId: nanoid(), organizationId: auth.orgId },
    });
    const filter = {
      groups: [{ conditions: [{ field: "tags", operator: "has_any_of", value: ["deploy"], junk: "x".repeat(1000) }] }],
      extra: { nested: true },
    };
    const { id } = unwrap(await createWebhook({
      name: "  Deploys  ",
      channelIds: [channelId],
      channelFilters: { [channelId]: filter as never },
    }));

    const webhook = await prisma.webhook.findUniqueOrThrow({ where: { id }, include: { channels: true } });
    expect(webhook.name).toBe("Deploys");
    expect(webhook.channels[0].filter).toEqual({
      groups: [{ conditions: [{ field: "tags", operator: "has_any_of", value: ["deploy"] }] }],
    });
  });
});
