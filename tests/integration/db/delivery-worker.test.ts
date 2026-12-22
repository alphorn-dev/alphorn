import { describe, expect, it, vi } from "vitest";
import { randomBytes } from "crypto";
import { encryptJson } from "@/lib/crypto/secrets";
import { prisma } from "@/lib/db";
import { DELIVERY_QUEUE, getQueue } from "@/lib/queue";
import { handleDelivery, type DeliveryJobData } from "@/worker/deliver";
import { createDeliveryFixture } from "../helpers/factories";
import {
  setTestChannelAtMostOnce,
  setTestChannelBehavior,
  testChannelCalls,
} from "../helpers/test-channel";

const MAX_RETRIES = 5;

async function getDelivery(id: string) {
  const row = await prisma.delivery.findUniqueOrThrow({ where: { id } });
  return row;
}

describe("handleDelivery - worker integration", () => {
  it("marks the delivery DELIVERED on channel success and records one send call", async () => {
    const { deliveryId } = await createDeliveryFixture();

    await handleDelivery({ deliveryId });

    const row = await getDelivery(deliveryId);
    expect(row.status).toBe("DELIVERED");
    expect(row.attempts).toBe(1);
    expect(row.deliveredAt).toBeInstanceOf(Date);
    expect(row.lastError).toBeNull();

    const calls = testChannelCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.notification.message).toBe("World");
    expect(calls[0]!.context.deliveryId).toBe(deliveryId);
  });

  it("decrypts an encrypted channel config before sending", async () => {
    const { deliveryId } = await createDeliveryFixture();
    const delivery = await getDelivery(deliveryId);
    process.env.ENCRYPTION_KEY = randomBytes(32).toString("base64");
    try {
      await prisma.channel.update({
        where: { id: delivery.channelId },
        data: { config: encryptJson({ label: "secret-label" }) },
      });

      await handleDelivery({ deliveryId });

      expect((await getDelivery(deliveryId)).status).toBe("DELIVERED");
      expect(testChannelCalls()[0]!.config).toEqual({ label: "secret-label" });
    } finally {
      delete process.env.ENCRYPTION_KEY;
    }
  });

  it("never retries an at-most-once channel: attempts are exhausted before the send", async () => {
    const { deliveryId } = await createDeliveryFixture();
    setTestChannelAtMostOnce();
    setTestChannelBehavior({ kind: "transient", message: "gateway 502" });

    // Resolves instead of throwing DeliveryRetryError, so pg-boss does not retry.
    await handleDelivery({ deliveryId });

    const row = await getDelivery(deliveryId);
    expect(row.status).toBe("FAILED");
    expect(row.attempts).toBe(MAX_RETRIES);
    expect(testChannelCalls()).toHaveLength(1);
  });

  it("records FAILED and re-throws on a transient error when attempts remain", async () => {
    const { deliveryId } = await createDeliveryFixture();
    setTestChannelBehavior({ kind: "transient", message: "gateway 502" });

    await expect(handleDelivery({ deliveryId })).rejects.toThrow(/^Delivery failed: Error$/); // the provider response only lands in lastError

    const row = await getDelivery(deliveryId);
    expect(row.status).toBe("FAILED");
    expect(row.attempts).toBe(1);
    expect(row.lastError).toBe("gateway 502");
    expect(row.deliveredAt).toBeNull();
  });

  it("stops re-throwing once attempts reach MAX_RETRIES", async () => {
    const { deliveryId } = await createDeliveryFixture();
    await prisma.delivery.update({
      where: { id: deliveryId },
      data: { attempts: MAX_RETRIES - 1 },
    });
    setTestChannelBehavior({ kind: "transient", message: "still flaky" });

    // The Nth attempt increments to MAX_RETRIES and must NOT re-throw
    // (pg-boss would otherwise keep retrying past the terminal state).
    await expect(handleDelivery({ deliveryId })).resolves.toBeUndefined();

    const row = await getDelivery(deliveryId);
    expect(row.status).toBe("FAILED");
    expect(row.attempts).toBe(MAX_RETRIES);
    expect(row.lastError).toBe("still flaky");
  });

  it("treats PermanentChannelError as terminal on the first attempt", async () => {
    const { deliveryId } = await createDeliveryFixture();
    setTestChannelBehavior({
      kind: "permanent",
      message: "invalid webhook URL",
    });

    await expect(handleDelivery({ deliveryId })).resolves.toBeUndefined();

    const row = await getDelivery(deliveryId);
    expect(row.status).toBe("FAILED");
    // Permanent failures exhaust attempts so the sweep never re-enqueues them.
    expect(row.attempts).toBe(MAX_RETRIES);
    expect(row.lastError).toBe("invalid webhook URL");
  });

  it("fails without throwing when the channel type is unknown", async () => {
    const { deliveryId } = await createDeliveryFixture({
      channelType: "not-a-real-channel-type",
    });

    await expect(handleDelivery({ deliveryId })).resolves.toBeUndefined();

    const row = await getDelivery(deliveryId);
    expect(row.status).toBe("FAILED");
    expect(row.lastError).toContain("Unknown channel type");
    // Unknown channel type is permanent: attempts are exhausted, not bumped.
    expect(row.attempts).toBe(MAX_RETRIES);
    expect(testChannelCalls()).toHaveLength(0);
  });

  it("drops the job without throwing when the delivery was deleted", async () => {
    // Cascade-deleted with its project or account: a pg-boss retry would not help.
    await expect(
      handleDelivery({ deliveryId: "00000000-0000-0000-0000-000000000000" }),
    ).resolves.toBeUndefined();
  });

  it("propagates the trace context argument into the channel call", async () => {
    const { deliveryId } = await createDeliveryFixture();
    const trace = ["upstream_public_id"];

    await handleDelivery({ deliveryId, trace });

    const [call] = testChannelCalls();
    expect(call!.context.trace).toEqual(trace);
  });

  it("records an error that contains a NUL byte", async () => {
    const { deliveryId } = await createDeliveryFixture();
    setTestChannelBehavior({ kind: "permanent", message: "error 400: b\0a\0d" });

    await handleDelivery({ deliveryId });

    expect(await getDelivery(deliveryId)).toMatchObject({ status: "FAILED", lastError: "error 400: bad" });
  });

  it("reschedules a throttled burst once per delivery and sends each at its slot", async () => {
    // Telegram's cap is 20 per minute.
    const { deliveryId, messageId, channelId } = await createDeliveryFixture({ channelType: "telegram" });
    const more = await prisma.delivery.createManyAndReturn({
      data: Array.from({ length: 44 }, () => ({ messageId, channelId })),
    });
    const ids = [deliveryId, ...more.map((d) => d.id)];
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("{}"));
    try {
      await prisma.channel.update({ where: { id: channelId }, data: { config: { botToken: "t", chatId: "1" } } });
      const start = Date.now();
      for (const id of ids) await handleDelivery({ deliveryId: id });
      expect(fetchMock).toHaveBeenCalledTimes(20);

      const boss = await getQueue();
      const jobs = await boss.findJobs<DeliveryJobData>(DELIVERY_QUEUE, { queued: true });
      expect(jobs).toHaveLength(25);
      expect(jobs.every((j) => j.groupId === channelId)).toBe(true);

      const waiting = await prisma.delivery.findMany({ where: { status: "PENDING" } });
      expect(waiting).toHaveLength(25);
      for (const row of waiting) {
        expect(row.attempts).toBe(0);
        const slot = jobs.find((j) => j.data.deliveryId === row.id)!.data.slot!;
        expect(row.updatedAt.getTime()).toBe(slot);
        expect(slot).toBeGreaterThan(start + 55_000);
      }

      // At its slot, every job sends right away and queues nothing new.
      vi.useFakeTimers({ toFake: ["Date"] });
      for (const job of jobs) {
        vi.setSystemTime(job.data.slot!);
        await handleDelivery(job.data);
      }
      expect(fetchMock).toHaveBeenCalledTimes(45);
      expect(await prisma.delivery.count({ where: { status: "DELIVERED" } })).toBe(45);
      expect(await boss.findJobs(DELIVERY_QUEUE, { queued: true })).toHaveLength(25);
    } finally {
      vi.useRealTimers();
      fetchMock.mockRestore();
    }
  });
});
