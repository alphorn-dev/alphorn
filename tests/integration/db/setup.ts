import "./load-env";
import { afterAll, beforeAll, beforeEach } from "vitest";

// Real channel handlers register themselves as a side-effect on import, so
// pull them in before the test handler so getChannel() resolves both.
import "@/channels";
import "../helpers/test-channel";

import { prisma } from "@/lib/db";
import { getQueue, DELIVERY_QUEUE } from "@/lib/queue";
import { resetTestChannel } from "../helpers/test-channel";
import { assertTestDatabase } from "./test-database";

// Also checked once in global-setup.ts; repeated here because this file truncates.
assertTestDatabase();

beforeAll(async () => {
  // Warm pg-boss so its schema and queue tables exist before truncation runs.
  const boss = await getQueue();
  await boss.createQueue(DELIVERY_QUEUE).catch(() => {
    // createQueue throws if the queue already exists; that's fine.
  });
});

beforeEach(async () => {
  resetTestChannel();

  // Cascade from the aggregate roots wipes every org-scoped row (webhooks,
  // channels, deliveries, messages, subscriptions, settings, members,
  // invitations, invite links) and every user-scoped row (sessions,
  // accounts, two-factor records).
  await prisma.$executeRawUnsafe(
    'TRUNCATE "Organization", "User", "Verification", "RateLimit", "PaddleEvent", "SubscriptionEvent", "AdminAction" RESTART IDENTITY CASCADE',
  );

  const boss = await getQueue();
  await boss.deleteAllJobs(DELIVERY_QUEUE);
});

afterAll(async () => {
  const boss = await getQueue();
  await boss.stop({ graceful: false });
  await prisma.$disconnect();
});
