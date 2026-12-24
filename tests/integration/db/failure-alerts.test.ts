import { nanoid } from "nanoid";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db";
import { DELIVERY_QUEUE, getQueue } from "@/lib/queue";
import { getChannel, registerChannel } from "@/channels/registry";
import { CHANNEL_RATE_LIMITS, handleDelivery } from "@/worker/deliver";
import { handleFailureAlert } from "@/worker/failure-alert";
import { FAILURE_ALERT_QUEUE, notifyFailure, type FailureAlertJobData } from "@/worker/failure-notifier";
import { startSweep } from "@/worker/sweep";
import { createDeliveryFixture } from "../helpers/factories";
import { setTestChannelBehavior, TEST_CHANNEL_TYPE } from "../helpers/test-channel";

const HOUR = 3_600_000;
const ALERT_TYPE = "failure-alert-test-channel";
const ago = (ms: number) => new Date(Date.now() - ms);
const send = vi.fn(async (): Promise<void> => {});

type Fixture = Awaited<ReturnType<typeof createDeliveryFixture>> & { alertChannelId: string };

/** A project with one delivery and its own failure notification channel. */
async function createFixture(): Promise<Fixture> {
  const alertChannelId = `ch_alert_${nanoid(8)}`;
  const fx = await createDeliveryFixture({ failureNotificationChannelId: alertChannelId });
  await prisma.channel.create({
    data: {
      id: alertChannelId,
      name: "Alerts",
      type: ALERT_TYPE,
      config: {},
      publicId: nanoid(12),
      organizationId: fx.organizationId,
    },
  });
  return { ...fx, alertChannelId };
}

async function alertJobs() {
  const boss = await getQueue();
  const jobs = await boss.findJobs<FailureAlertJobData>(FAILURE_ALERT_QUEUE);
  return jobs.sort((a, b) => a.startAfter.getTime() - b.startAfter.getTime());
}

const addDelivery = (fx: Fixture, data: object) =>
  prisma.delivery.create({ data: { messageId: fx.messageId, channelId: fx.channelId, ...data } });

/** A delivery that failed for good now. */
const addFailed = (fx: Fixture, data: object = {}) =>
  addDelivery(fx, { status: "FAILED", attempts: 5, lastError: "boom", ...data });

const sentText = (call = 0) => (send.mock.calls as unknown[][])[call][1] as { title: string; message: string };

beforeAll(async () => {
  registerChannel({ ...getChannel(TEST_CHANNEL_TYPE)!, type: ALERT_TYPE, send });
  await (await getQueue()).createQueue(FAILURE_ALERT_QUEUE);
});

beforeEach(async () => {
  send.mockReset().mockResolvedValue(undefined);
  await (await getQueue()).deleteAllJobs(FAILURE_ALERT_QUEUE);
});

afterEach(() => {
  vi.useRealTimers();
  delete CHANNEL_RATE_LIMITS[ALERT_TYPE];
});

describe("queueing", () => {
  it("queues one alert at once and one for everything else in the window, however many fail", async () => {
    const fx = await createFixture();
    setTestChannelBehavior({ kind: "permanent", message: "target is gone" });
    const more = await Promise.all(Array.from({ length: 9 }, () => addDelivery(fx, {})));
    for (const id of [fx.deliveryId, ...more.map((d) => d.id)]) await handleDelivery({ deliveryId: id });

    const jobs = await alertJobs();
    expect(jobs).toHaveLength(2);
    expect(jobs[0].startAfter.getTime()).toBeLessThanOrEqual(Date.now());
    expect(jobs[1].startAfter.getTime()).toBeGreaterThan(Date.now());
    // Ids and a time only: nothing from the config or the provider's answer.
    for (const job of jobs) expect(job.data).toEqual({ alertId: expect.any(String), channelId: fx.channelId, since: expect.any(String) });
    expect(jobs[0].data.alertId).not.toBe(jobs[1].data.alertId);

    await handleFailureAlert(jobs[1].data);
    expect(sentText().title).toBe("9 deliveries failed");
    expect(sentText().message).toContain("Error: target is gone");
  });

  it("queues nothing without a failure channel, or when that channel itself failed", async () => {
    const { channelId } = await createDeliveryFixture();
    await notifyFailure(channelId, new Date());
    const fx = await createFixture();
    await notifyFailure(fx.alertChannelId, new Date());
    expect(await alertJobs()).toHaveLength(0);
  });
});

describe("sending", () => {
  it("names webhook, channel, message, error and attempts of a single failure", async () => {
    const fx = await createFixture();
    const since = ago(1_000).toISOString();
    await addFailed(fx);
    await addFailed(fx, { lastError: "Channel disabled" }); // dropped on purpose, not counted
    await addFailed(fx, { attempts: 2 }); // still being retried

    await handleFailureAlert({ alertId: "alert-1", channelId: fx.channelId, since });

    expect(send).toHaveBeenCalledExactlyOnceWith(
      {},
      {
        title: "Delivery failed",
        message: [
          "Webhook: Test webhook",
          `Channel: Test channel (${TEST_CHANNEL_TYPE})`,
          "Message: Hello",
          "Error: boom",
          "Attempts: 5",
        ].join("\n"),
      },
      { channelId: fx.alertChannelId, channelPublicId: expect.any(String), deliveryId: "alert-1", trace: [] },
    );
  });

  it("sends nothing to a disabled failure channel, or when nothing is failed anymore", async () => {
    const fx = await createFixture();
    const job = { alertId: "alert-1", channelId: fx.channelId, since: ago(1_000).toISOString() };
    await handleFailureAlert(job); // resent meanwhile
    await addFailed(fx);
    await prisma.channel.update({ where: { id: fx.alertChannelId }, data: { enabled: false } });
    await handleFailureAlert(job);
    expect(send).not.toHaveBeenCalled();
  });

  it("waits for a slot of the alert channel's rate limit", async () => {
    CHANNEL_RATE_LIMITS[ALERT_TYPE] = { limit: 1, windowMs: 60_000 };
    const fx = await createFixture();
    const job = { alertId: "alert-1", channelId: fx.channelId, since: ago(1_000).toISOString() };
    await addFailed(fx);

    await handleFailureAlert(job);
    await handleFailureAlert(job);
    expect(send).toHaveBeenCalledTimes(1);

    const [waiting] = await alertJobs();
    expect(waiting.data).toEqual({ ...job, slot: expect.any(Number) });
    expect(waiting.startAfter.getTime()).toBeGreaterThan(Date.now() + 30_000);

    // Back at its slot it sends without reserving another one.
    await handleFailureAlert({ ...waiting.data, slot: Date.now() });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("comes back after a 429, when the target asks for it", async () => {
    const fx = await createFixture();
    const job = { alertId: "alert-1", channelId: fx.channelId, since: ago(1_000).toISOString() };
    await addFailed(fx);
    send.mockRejectedValueOnce(Object.assign(new Error("slow down"), { status: 429, retryAfterMs: 120_000 }));

    await handleFailureAlert(job);

    const [again] = await alertJobs();
    expect(again.data).toEqual({ ...job, rateLimited: 1 });
    expect(again.startAfter.getTime()).toBeGreaterThan(Date.now() + 100_000);
    await handleFailureAlert(again.data);
    expect(send).toHaveBeenCalledTimes(2);
    // Same idempotency key both times: PagerDuty, Opsgenie and Matrix drop the repeat.
    const contexts = (send.mock.calls as unknown[][]).map((args) => args[2]);
    expect(contexts[1]).toEqual(contexts[0]);
    expect(contexts[0]).toMatchObject({ deliveryId: "alert-1", trace: [] });
  });

  it("leaves other failures to pg-boss without the provider's text, and never alerts about itself", async () => {
    const { PermanentChannelError } = await import("@/channels/errors");
    const fx = await createFixture();
    const job = { alertId: "alert-1", channelId: fx.channelId, since: ago(1_000).toISOString() };
    await addFailed(fx);

    send.mockRejectedValueOnce(Object.assign(new Error("503: secret body"), { status: 503 }));
    await expect(handleFailureAlert(job)).rejects.toThrow(/^Failure notification failed: Error$/);
    send.mockRejectedValueOnce(new PermanentChannelError("bad token"));
    await expect(handleFailureAlert(job)).resolves.toBeUndefined();
    expect(await alertJobs()).toHaveLength(0);
  });
});

describe("deliveries the sweep gives up on", () => {
  async function sweep(instances: number) {
    vi.useFakeTimers({ toFake: ["setInterval"] });
    for (let i = 0; i < instances; i++) startSweep();
    vi.advanceTimersByTime(60_000);
    vi.useRealTimers();
  }

  it("alerts once per channel for expired, lost and stuck ones, with several sweeps running", async () => {
    const old = { createdAt: ago(25 * HOUR), updatedAt: ago(HOUR) };
    const cases: object[] = [
      { ...old, status: "STALE", lastError: "Delivery was never picked up by a worker" },
      { ...old, status: "FAILED", attempts: 2, lastError: "timeout" },
      { status: "PROCESSING", attempts: 5, updatedAt: ago(HOUR) },
    ];
    const fixtures: Fixture[] = [];
    for (const data of cases) {
      const fx = await createFixture();
      await prisma.delivery.delete({ where: { id: fx.deliveryId } });
      await Promise.all([1, 2, 3].map(() => addDelivery(fx, data)));
      fixtures.push(fx);
    }
    const disabled = await createFixture();
    await prisma.channel.update({ where: { id: disabled.channelId }, data: { enabled: false } });
    await addDelivery(disabled, cases[0]);

    await sweep(3);
    await vi.waitFor(async () => {
      expect(new Set((await alertJobs()).map((j) => j.data.channelId))).toEqual(
        new Set(fixtures.map((f) => f.channelId)),
      );
    });
    await new Promise((resolve) => setTimeout(resolve, 500)); // the other sweeps finish

    // However the instances split the rows, the first alert per channel is due now.
    const due = (await alertJobs()).filter((j) => j.startAfter.getTime() <= Date.now());
    expect(due).toHaveLength(3);
    for (const job of due) await handleFailureAlert(job.data);
    expect(send).toHaveBeenCalledTimes(3);
    const texts = send.mock.calls.map((_, i) => sentText(i));
    for (const { title } of texts) expect(title).toBe("3 deliveries failed");
    expect(texts.some((t) => t.message.includes("Error: timeout"))).toBe(true);

    // A second sweep finds nothing new to give up.
    const before = (await alertJobs()).length;
    await sweep(1);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(await alertJobs()).toHaveLength(before);
    expect(await (await getQueue()).findJobs(DELIVERY_QUEUE, { queued: true })).toHaveLength(0);
  });
});
