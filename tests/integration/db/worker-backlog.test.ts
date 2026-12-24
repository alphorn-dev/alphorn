import { nanoid } from "nanoid";
import { expect, it, vi } from "vitest";

const handled = vi.hoisted(() => ({ count: 0 }));
vi.mock("@/worker/deliver", () => ({
  DeliveryRetryError: class extends Error {},
  handleDelivery: async () => {
    handled.count++;
  },
}));
vi.mock("@/worker/sweep", () => ({ startSweep: () => {} }));
vi.mock("@/worker/retention", () => ({ startRetentionSweep: () => {}, startAuditRetention: () => {} }));
vi.mock("@/worker/plan-expiry", () => ({ startPlanExpiry: () => {} }));

import { DELIVERY_QUEUE, getQueue } from "@/lib/queue";
import { startWorker } from "@/worker";

it("works off more jobs than it has slots without waiting for the next poll", async () => {
  vi.stubEnv("WORKER_CONCURRENCY", "2");
  await startWorker();
  const queue = await getQueue();
  // Both slots must be asleep in the 30 s backstop poll, as on an idle instance.
  await new Promise((resolve) => setTimeout(resolve, 1_000));

  await queue.insert(DELIVERY_QUEUE, Array.from({ length: 10 }, () => ({ data: { deliveryId: nanoid() } })));

  await vi.waitFor(() => expect(handled.count).toBe(10), { timeout: 8_000, interval: 100 });
}, 20_000);
