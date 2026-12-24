import { nanoid } from "nanoid";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db";
import { TEST_CHANNEL_TYPE } from "../helpers/test-channel";

const auth = vi.hoisted(() => ({ orgId: "", userId: "usr_guards" }));
vi.mock("@/lib/auth/server", () => ({
  requireAdminOrOwner: async () => ({ orgId: auth.orgId, session: { user: { id: auth.userId } } }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { deleteChannel, testChannel, testChannelConfig, updateChannel } from "@/app/(dashboard)/channels/actions";
import { getChannel } from "@/channels/registry";

async function createChannel(type = TEST_CHANNEL_TYPE) {
  return prisma.channel.create({
    data: { id: `ch_${nanoid(10)}`, name: "c", type, config: {}, publicId: nanoid(12), organizationId: auth.orgId },
  });
}

async function createProject() {
  auth.orgId = `org_${nanoid(10)}`;
  await prisma.organization.create({ data: { id: auth.orgId, name: "Guards org" } });
}

beforeEach(async () => {
  await prisma.user.create({ data: { id: auth.userId, email: `${auth.userId}@example.com`, name: "Actor" } });
  await createProject();
});

describe("the channel that receives the failure alerts", () => {
  it("can be neither deleted nor disabled until the setting changes", async () => {
    const channel = await createChannel();
    await prisma.organizationSettings.create({
      data: { organizationId: auth.orgId, failureNotificationChannelId: channel.id },
    });
    const refused = { ok: false, error: expect.stringMatching(/failure notifications.*settings/i) };

    expect(await deleteChannel(channel.id)).toEqual(refused);
    expect(await updateChannel(channel.id, { name: "c", config: {}, enabled: false })).toEqual(refused);
    expect(await prisma.channel.findUniqueOrThrow({ where: { id: channel.id } })).toMatchObject({
      enabled: true,
      deletedAt: null,
    });
    expect(await updateChannel(channel.id, { name: "renamed", config: {}, enabled: true })).toMatchObject({ ok: true });

    await prisma.organizationSettings.update({
      where: { organizationId: auth.orgId },
      data: { failureNotificationChannelId: null },
    });
    expect(await deleteChannel(channel.id)).toMatchObject({ ok: true });
  });
});

describe("channel tests", () => {
  it("are limited per project, saved and unsaved channels together", async () => {
    const test = vi.fn(async () => {});
    getChannel(TEST_CHANNEL_TYPE)!.test = test;
    const { id } = await createChannel();

    for (let i = 0; i < 10; i++) {
      expect(await testChannel(id)).toMatchObject({ ok: true });
      expect(await testChannelConfig({ type: TEST_CHANNEL_TYPE, config: {} })).toMatchObject({ ok: true });
    }
    const refused = { ok: false, error: expect.stringMatching(/too many/i) };
    expect(await testChannel(id)).toEqual(refused);
    expect(await testChannelConfig({ type: TEST_CHANNEL_TYPE, config: {} })).toEqual(refused);
    expect(test).toHaveBeenCalledTimes(20);

    await createProject();
    expect(await testChannelConfig({ type: TEST_CHANNEL_TYPE, config: {} })).toMatchObject({ ok: true });
  });
});
