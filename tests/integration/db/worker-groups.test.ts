import { nanoid } from "nanoid";
import { expect, it, vi } from "vitest";

const handled = vi.hoisted(() => ({ slow: 0, slowNow: 0, slowMax: 0, other: [] as string[] }));
vi.mock("@/worker/deliver", () => ({
  DeliveryRetryError: class extends Error {},
  handleDelivery: async ({ deliveryId }: { deliveryId: string }) => {
    if (!deliveryId.startsWith("slow")) {
      handled.other.push(deliveryId);
      return;
    }
    handled.slowMax = Math.max(handled.slowMax, ++handled.slowNow);
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    handled.slowNow--;
    handled.slow++;
  },
}));
vi.mock("@/worker/sweep", () => ({ startSweep: () => {} }));
vi.mock("@/worker/retention", () => ({ startRetentionSweep: () => {}, startAuditRetention: () => {} }));
vi.mock("@/worker/plan-expiry", () => ({ startPlanExpiry: () => {} }));

import { DELIVERY_QUEUE, getQueue } from "@/lib/queue";
import { startWorker } from "@/worker";

it("keeps slots free for other channels while one channel hangs, and still works off its jobs", async () => {
  vi.stubEnv("WORKER_CONCURRENCY", "4"); // one slot per channel
  await startWorker();
  const queue = await getQueue();
  await new Promise((resolve) => setTimeout(resolve, 1_000)); // all slots asleep in the 30 s poll

  await queue.insert(
    DELIVERY_QUEUE,
    Array.from({ length: 6 }, () => ({ data: { deliveryId: `slow-${nanoid()}` }, group: { id: "ch_slow" } })),
  );
  await vi.waitFor(() => expect(handled.slowNow).toBeGreaterThan(0), { timeout: 5_000 });

  const executeSql = vi.spyOn(queue.getDb(), "executeSql");
  await queue.insert(DELIVERY_QUEUE, [
    { data: { deliveryId: "fast" }, group: { id: "ch_fast" } },
    { data: { deliveryId: "ungrouped" } }, // queued by an older version
  ]);
  await vi.waitFor(() => expect(handled.other.sort()).toEqual(["fast", "ungrouped"]), { timeout: 1_000, interval: 20 });
  expect(handled.slow).toBeLessThan(2);

  // Held-back jobs are neither lost nor polled for in a loop.
  await vi.waitFor(() => expect(handled.slow).toBe(6), { timeout: 15_000, interval: 100 });
  expect(handled.slowMax).toBe(1);
  expect(executeSql.mock.calls.length).toBeLessThan(100);
}, 30_000);
