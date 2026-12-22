import { describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db";
import { createDeliveryFixture } from "../helpers/factories";

const auth = vi.hoisted(() => ({ orgId: "" }));
vi.mock("@/lib/auth/server", () => ({
  requireAdminOrOwner: async () => ({ orgId: auth.orgId }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { resendDelivery, resendFailedDeliveries } from "@/app/(dashboard)/messages/actions";

describe("resendDelivery", () => {
  it("refuses deliveries past the 24h retry window instead of leaving them PENDING", async () => {
    const fixture = await createDeliveryFixture();
    auth.orgId = fixture.organizationId;
    await prisma.delivery.update({
      where: { id: fixture.deliveryId },
      data: { status: "FAILED", createdAt: new Date(Date.now() - 25 * 60 * 60 * 1000) },
    });

    expect(await resendDelivery(fixture.deliveryId)).toEqual({
      ok: false,
      error: "Deliveries older than 24 hours can't be resent",
    });
    const after = await prisma.delivery.findUniqueOrThrow({ where: { id: fixture.deliveryId } });
    expect(after.status).toBe("FAILED");
  });
});

describe("resend safety", () => {
  const queued = (deliveryId: string) =>
    prisma.$queryRaw<unknown[]>`SELECT 1 FROM pgboss.job WHERE data->>'deliveryId' = ${deliveryId}`;

  it("does not queue a delivery that something else picked up in between", async () => {
    const fixture = await createDeliveryFixture();
    auth.orgId = fixture.organizationId;
    await prisma.delivery.update({ where: { id: fixture.deliveryId }, data: { status: "STALE" } });

    // Both resends still read STALE, then wait for the row the worker is claiming.
    let resends: Promise<{ ok: boolean }[]> | undefined;
    await prisma.$transaction(async (tx) => {
      await tx.delivery.update({ where: { id: fixture.deliveryId }, data: { status: "PROCESSING" } });
      resends = Promise.all([resendDelivery(fixture.deliveryId), resendFailedDeliveries(fixture.messageId)]);
      await new Promise((resolve) => setTimeout(resolve, 1000));
    });

    expect((await resends!).map((r) => r.ok)).toEqual([false, false]);
    expect(await queued(fixture.deliveryId)).toHaveLength(0);
    const after = await prisma.delivery.findUniqueOrThrow({ where: { id: fixture.deliveryId } });
    expect(after.status).toBe("PROCESSING");
  });

  it("refuses deliveries of a deleted channel", async () => {
    const fixture = await createDeliveryFixture();
    auth.orgId = fixture.organizationId;
    await prisma.delivery.update({ where: { id: fixture.deliveryId }, data: { status: "FAILED" } });
    await prisma.channel.update({ where: { id: fixture.channelId }, data: { deletedAt: new Date() } });

    expect(await resendDelivery(fixture.deliveryId)).toEqual({ ok: false, error: "This channel was deleted" });
    expect((await resendFailedDeliveries(fixture.messageId)).ok).toBe(false);
    expect(await queued(fixture.deliveryId)).toHaveLength(0);
  });

  it("limits resends per project", async () => {
    const fixture = await createDeliveryFixture();
    auth.orgId = fixture.organizationId;
    await prisma.rateLimit.create({
      data: { id: fixture.organizationId, key: `app:resend:${fixture.organizationId}`, count: 60, lastRequest: Date.now() },
    });
    const error = "Too many resends, try again in a minute";
    expect(await resendDelivery(fixture.deliveryId)).toEqual({ ok: false, error });
    expect(await resendFailedDeliveries(fixture.messageId)).toEqual({ ok: false, error });
  });
});

describe("resendFailedDeliveries", () => {
  it("re-queues failed and stale deliveries but leaves delivered and expired ones alone", async () => {
    const fixture = await createDeliveryFixture();
    auth.orgId = fixture.organizationId;
    await prisma.delivery.update({
      where: { id: fixture.deliveryId },
      data: { status: "FAILED", lastError: "boom" },
    });
    const extra = (status: "STALE" | "DELIVERED" | "FAILED", createdAt = new Date()) =>
      prisma.delivery.create({
        data: { messageId: fixture.messageId, channelId: fixture.channelId, status, createdAt },
      });
    const stale = await extra("STALE");
    const delivered = await extra("DELIVERED");
    const expired = await extra("FAILED", new Date(Date.now() - 25 * 60 * 60 * 1000));

    expect(await resendFailedDeliveries(fixture.messageId)).toEqual({ ok: true, data: 2 });

    const status = async (id: string) =>
      (await prisma.delivery.findUniqueOrThrow({ where: { id } })).status;
    expect(await status(fixture.deliveryId)).toBe("PENDING");
    expect(await status(stale.id)).toBe("PENDING");
    expect(await status(delivered.id)).toBe("DELIVERED");
    expect(await status(expired.id)).toBe("FAILED");
  });

  it("refuses when nothing can be resent", async () => {
    const fixture = await createDeliveryFixture();
    auth.orgId = fixture.organizationId;
    expect(await resendFailedDeliveries(fixture.messageId)).toEqual({
      ok: false,
      error: "No failed deliveries can be resent",
    });
  });

  it("does not touch another organization's deliveries", async () => {
    const fixture = await createDeliveryFixture();
    await prisma.delivery.update({ where: { id: fixture.deliveryId }, data: { status: "FAILED" } });
    auth.orgId = (await createDeliveryFixture()).organizationId;
    expect((await resendFailedDeliveries(fixture.messageId)).ok).toBe(false);
    const after = await prisma.delivery.findUniqueOrThrow({ where: { id: fixture.deliveryId } });
    expect(after.status).toBe("FAILED");
  });
});
