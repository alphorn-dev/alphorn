import { describe, expect, it, vi } from "vitest";
import { nanoid } from "nanoid";
import { prisma } from "@/lib/db";
import { persistMessageAndEnqueueDeliveries } from "@/lib/delivery";
import { DELIVERY_QUEUE, getQueue } from "@/lib/queue";
import { TEST_CHANNEL_TYPE } from "../helpers/test-channel";

interface DeliveryJobPayload {
  deliveryId: string;
  trace?: string[];
}

async function seedWebhookWithChannels(count: number) {
  const orgId = `org_${nanoid(10)}`;
  await prisma.organization.create({
    data: { id: orgId, name: "Enqueue Org" },
  });

  const webhook = await prisma.webhook.create({
    data: {
      id: `wh_${nanoid(10)}`,
      name: "Enqueue webhook",
      apiKeyHash: `hash_${nanoid(20)}`,
      apiKeyPrefix: "alp_test",
      publicId: nanoid(12),
      organizationId: orgId,
    },
  });

  const channelIds: string[] = [];
  for (let i = 0; i < count; i++) {
    const ch = await prisma.channel.create({
      data: {
        id: `ch_${nanoid(10)}`,
        name: `Enqueue channel ${i}`,
        type: TEST_CHANNEL_TYPE,
        config: {},
        publicId: nanoid(12),
        organizationId: orgId,
      },
    });
    channelIds.push(ch.id);
  }

  return { webhookId: webhook.id, channelIds };
}

describe("persistMessageAndEnqueueDeliveries - integration", () => {
  it("inserts Message + Deliveries in one round-trip and enqueues one pg-boss job per delivery", async () => {
    const { webhookId, channelIds } = await seedWebhookWithChannels(3);

    const { messageId } = await persistMessageAndEnqueueDeliveries({
      webhookId,
      title: "t",
      message: "m",
      priority: 5,
      tags: ["a", "b"],
      payload: { hello: "world" },
      channelIds,
    });

    const message = await prisma.message.findUniqueOrThrow({
      where: { id: messageId },
    });
    expect(message.priority).toBe(5);
    expect(message.tags).toEqual(["a", "b"]);
    expect(message.payload).toEqual({ hello: "world" });

    const deliveries = await prisma.delivery.findMany({
      where: { messageId },
      orderBy: { channelId: "asc" },
    });
    expect(deliveries).toHaveLength(3);
    expect(deliveries.every((d) => d.status === "PENDING")).toBe(true);
    expect(new Set(deliveries.map((d) => d.channelId))).toEqual(
      new Set(channelIds),
    );

    const boss = await getQueue();
    const jobs = await boss.findJobs<DeliveryJobPayload>(DELIVERY_QUEUE, {
      queued: true,
    });
    expect(jobs).toHaveLength(3);

    const enqueuedDeliveryIds = jobs.map((j) => j.data.deliveryId).sort();
    expect(enqueuedDeliveryIds).toEqual(deliveries.map((d) => d.id).sort());
    expect(jobs.every((j) => j.data.trace === undefined)).toBe(true);
    // Grouped by channel, so one hanging target can't take every worker slot.
    const channelOf = new Map(deliveries.map((d) => [d.id, d.channelId]));
    expect(jobs.every((j) => j.groupId === channelOf.get(j.data.deliveryId))).toBe(true);
  });

  it("propagates the trace array onto every enqueued job", async () => {
    const { webhookId, channelIds } = await seedWebhookWithChannels(2);
    const trace = ["hop_a", "hop_b"];

    await persistMessageAndEnqueueDeliveries({
      webhookId,
      title: null,
      message: "m",
      priority: null,
      tags: [],
      payload: null,
      channelIds,
      trace,
    });

    const boss = await getQueue();
    const jobs = await boss.findJobs<DeliveryJobPayload>(DELIVERY_QUEUE, {
      queued: true,
    });
    expect(jobs).toHaveLength(2);
    expect(jobs.every((j) => Array.isArray(j.data.trace))).toBe(true);
    expect(jobs[0]!.data.trace).toEqual(trace);
  });

  it("writes the Message but enqueues nothing when channelIds is empty", async () => {
    const { webhookId } = await seedWebhookWithChannels(0);

    const { messageId } = await persistMessageAndEnqueueDeliveries({
      webhookId,
      title: null,
      message: "no fanout",
      priority: null,
      tags: [],
      payload: null,
      channelIds: [],
    });

    const deliveries = await prisma.delivery.findMany({ where: { messageId } });
    expect(deliveries).toHaveLength(0);

    const boss = await getQueue();
    const jobs = await boss.findJobs<DeliveryJobPayload>(DELIVERY_QUEUE, {
      queued: true,
    });
    expect(jobs).toHaveLength(0);
  });

  it("keeps the message when the queue fails, with deliveries the sweep can pick up", async () => {
    const { webhookId, channelIds } = await seedWebhookWithChannels(2);
    const insert = vi.spyOn(await getQueue(), "insert").mockRejectedValueOnce(new Error("queue down"));

    const { messageId } = await persistMessageAndEnqueueDeliveries({
      webhookId, title: "t", message: "m", priority: null, tags: [], payload: null, channelIds,
    });

    expect(insert).toHaveBeenCalledOnce();
    insert.mockRestore();
    const deliveries = await prisma.delivery.findMany({ where: { messageId } });
    // PENDING, never attempted: markStaleDeliveries, then reenqueueOrphanedDeliveries.
    expect(deliveries.map((d) => [d.status, d.attempts])).toEqual([["PENDING", 0], ["PENDING", 0]]);
  });

  it("stores a payload whose raw text held a deeply nested duplicate key", async () => {
    const { webhookId } = await seedWebhookWithChannels(0);
    const store = (payloadJson: string) =>
      persistMessageAndEnqueueDeliveries({
        webhookId, title: null, message: "m", priority: null, tags: [], payload: { a: 1 }, payloadJson, channelIds: [],
      });
    const nested = (depth: number) => `{"a":${"[".repeat(depth)}${"]".repeat(depth)},"a":1}`;
    // The receiver re-serializes above 1000 brackets, see MAX_RAW_BRACKETS in src/lib/ingest.ts.
    await expect(store(nested(20_000))).rejects.toThrow();
    await expect(store(nested(999))).resolves.toMatchObject({ messageId: expect.any(String) });
  });
});
