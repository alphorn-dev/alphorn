import { describe, expect, it } from "vitest";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { enforceRateLimit, RateLimitError, reserveSlot } from "@/lib/rate-limit";

describe("enforceRateLimit", () => {
  it("holds the cap under concurrent callers", async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 25 }, () => enforceRateLimit("t:concurrent", 10, 60_000)),
    );
    const accepted = results.filter((r) => r.status === "fulfilled").length;
    const rejected = results.filter(
      (r) => r.status === "rejected" && r.reason instanceof RateLimitError,
    ).length;
    expect(accepted).toBe(10);
    expect(rejected).toBe(15);
  });

  it("opens a new window once the old one is over", async () => {
    await enforceRateLimit("t:window", 1, 50);
    await expect(enforceRateLimit("t:window", 1, 50)).rejects.toBeInstanceOf(RateLimitError);
    await new Promise((r) => setTimeout(r, 60));
    await expect(enforceRateLimit("t:window", 1, 50)).resolves.toBeUndefined();
  });

  it("ends the window on time under steady traffic below the limit", async () => {
    // 2 of 3 allowed requests used, the first one 40 s ago: later requests must not extend the window.
    const start = BigInt(Date.now() - 40_000);
    await prisma.rateLimit.create({ data: { id: "1", key: "t:steady", count: 2, lastRequest: start } });
    await enforceRateLimit("t:steady", 3, 60_000);
    const row = await prisma.rateLimit.findUniqueOrThrow({ where: { key: "t:steady" } });
    expect(row).toMatchObject({ count: 3, lastRequest: start });

    const err = await enforceRateLimit("t:steady", 3, 60_000).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RateLimitError);
    expect((err as RateLimitError).retryAfterMs).toBeLessThanOrEqual(20_000);
  });

  it("keeps its counters when Better Auth cleans up the shared table", async () => {
    const ago = (ms: number) => BigInt(Date.now() - ms);
    await prisma.rateLimit.createMany({
      data: [
        { id: "1", key: "app:t:hour", count: 1, lastRequest: ago(59 * 60_000) },
        { id: "2", key: "app:t:expired", count: 1, lastRequest: ago(61 * 60_000) },
        { id: "3", key: "203.0.113.9|/ok", count: 1, lastRequest: ago(11_000) },
      ],
    });
    // The rolled-over window of this client's own counter starts the cleanup.
    const res = await auth.handler(
      new Request("http://localhost:3000/api/auth/ok", { headers: { "x-real-ip": "203.0.113.9" } }),
    );
    expect(res.status).toBe(200);

    const rows = await prisma.rateLimit.findMany({ orderBy: { id: "asc" }, select: { key: true } });
    expect(rows.map((r) => r.key)).toEqual(["app:t:hour", "203.0.113.9|/ok"]);
    await expect(enforceRateLimit("app:t:hour", 1, 60 * 60_000)).rejects.toBeInstanceOf(RateLimitError);
  });
});

describe("reserveSlot", () => {
  const far = () => Date.now() + 24 * 3_600_000;

  it("spreads concurrent reservations over consecutive windows", async () => {
    const slots = await Promise.all(Array.from({ length: 25 }, () => reserveSlot("t:slots", 10, 60_000, far())));
    const perSlot = new Map<number, number>();
    for (const slot of slots) perSlot.set(slot!, (perSlot.get(slot!) ?? 0) + 1);

    const times = [...perSlot.keys()].sort((a, b) => a - b);
    expect(times.map((t) => t - times[0])).toEqual([0, 60_000, 120_000]);
    expect(times.map((t) => perSlot.get(t))).toEqual([10, 10, 5]);
    expect(times[0]).toBeLessThanOrEqual(Date.now());
  });

  it("starts over once the last reserved window has passed", async () => {
    await prisma.rateLimit.create({
      data: { id: "1", key: "t:idle", count: 3, lastRequest: BigInt(Date.now() - 61_000) },
    });
    const before = Date.now();
    expect(await reserveSlot("t:idle", 3, 60_000, far())).toBeGreaterThanOrEqual(before);
    expect(await prisma.rateLimit.findUniqueOrThrow({ where: { key: "t:idle" } })).toMatchObject({ count: 1 });
  });

  it("reserves nothing when no slot is free before the deadline", async () => {
    await reserveSlot("t:late", 1, 60_000, far());
    const before = await prisma.rateLimit.findUniqueOrThrow({ where: { key: "t:late" } });
    expect(await reserveSlot("t:late", 1, 60_000, Date.now() + 30_000)).toBeNull();
    expect(await prisma.rateLimit.findUniqueOrThrow({ where: { key: "t:late" } })).toEqual(before);
  });
});
