import { afterEach, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db";
import { DELIVERY_QUEUE, getQueue } from "@/lib/queue";
import { startSweep } from "@/worker/sweep";
import { createDeliveryFixture } from "../helpers/factories";

const MIN = 60_000;
const ago = (ms: number) => new Date(Date.now() - ms);

afterEach(() => vi.useRealTimers());

async function sweepOnce() {
  vi.useFakeTimers({ toFake: ["setInterval"] });
  startSweep();
  vi.advanceTimersByTime(MIN);
  vi.useRealTimers();
}

it("leaves a delivery alone that waits for its slot, but not one nobody picked up", async () => {
  const { deliveryId: waiting, messageId, channelId } = await createDeliveryFixture();
  await prisma.delivery.update({
    where: { id: waiting },
    data: { createdAt: ago(60 * MIN), updatedAt: new Date(Date.now() + 30 * MIN) },
  });
  const add = (data: object) => prisma.delivery.create({ data: { messageId, channelId, ...data } });
  const lost = await add({ createdAt: ago(6 * MIN), updatedAt: ago(6 * MIN) });
  // Rate-limited or resent, and its job came too late: must not stay "Pending" forever.
  const late = await add({ createdAt: ago(25 * 60 * MIN), updatedAt: ago(61 * MIN), attempts: 2 });

  await sweepOnce();
  await vi.waitFor(async () => {
    expect(await prisma.delivery.findUniqueOrThrow({ where: { id: late.id } })).toMatchObject({
      status: "STALE",
      lastError: "Expired: undelivered after 24 hours",
    });
  });

  expect(await prisma.delivery.findUniqueOrThrow({ where: { id: lost.id } })).toMatchObject({ status: "STALE" });
  expect(await prisma.delivery.findUniqueOrThrow({ where: { id: waiting } })).toMatchObject({
    status: "PENDING",
    lastError: null,
  });
  const boss = await getQueue();
  expect(await boss.findJobs(DELIVERY_QUEUE, { queued: true })).toHaveLength(0);
});
