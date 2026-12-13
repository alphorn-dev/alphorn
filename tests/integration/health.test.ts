import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  queryRaw: vi.fn(),
  findFirst: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    $queryRaw: mocks.queryRaw,
    delivery: { findFirst: mocks.findFirst },
  },
}));

const req = (query = "") => new NextRequest(`http://localhost/api/health${query}`);

describe("GET /api/health", () => {
  beforeEach(() => {
    mocks.queryRaw.mockReset();
    mocks.findFirst.mockReset().mockResolvedValue(null);
  });

  it("returns 200 with status ok when the database is reachable", async () => {
    mocks.queryRaw.mockResolvedValue([{ "?column?": 1 }]);

    const { GET } = await import("@/app/api/health/route");
    const res = await GET(req());

    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    await expect(res.json()).resolves.toEqual({ status: "ok", version: "dev", deliveries: "ok" });
    expect(mocks.queryRaw).toHaveBeenCalledOnce();
    expect(mocks.findFirst).toHaveBeenCalledWith({
      where: { status: "PENDING", attempts: 0, createdAt: { lt: expect.any(Date) }, updatedAt: { lt: expect.any(Date) } },
      select: { id: true },
    });
  });

  it("reports a stalled queue but stays 200 so plain uptime monitors keep passing", async () => {
    mocks.queryRaw.mockResolvedValue([{ "?column?": 1 }]);
    mocks.findFirst.mockResolvedValue({ id: "del_1" });

    const { GET } = await import("@/app/api/health/route");
    const res = await GET(req());

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ status: "ok", version: "dev", deliveries: "stalled" });
  });

  it("returns 503 for a stalled queue when asked with ?deep=1", async () => {
    mocks.queryRaw.mockResolvedValue([{ "?column?": 1 }]);
    mocks.findFirst.mockResolvedValue({ id: "del_1" });

    const { GET } = await import("@/app/api/health/route");

    expect((await GET(req("?deep=1"))).status).toBe(503);
    mocks.findFirst.mockResolvedValue(null);
    expect((await GET(req("?deep=1"))).status).toBe(200);
  });

  it("returns 503 when the database query fails", async () => {
    mocks.queryRaw.mockRejectedValue(new Error("db down"));

    const { GET } = await import("@/app/api/health/route");
    const res = await GET(req());

    expect(res.status).toBe(503);
    expect(res.headers.get("cache-control")).toBe("no-store");
    // No error details: the endpoint is public.
    await expect(res.json()).resolves.toEqual({ status: "error", version: "dev" });
  });

  it("returns 503 after 2 s when the database hangs", async () => {
    vi.useFakeTimers();
    mocks.queryRaw.mockReturnValue(new Promise(() => {}));

    const { GET } = await import("@/app/api/health/route");
    const pending = GET(req());
    await vi.advanceTimersByTimeAsync(2000);
    const res = await pending;
    vi.useRealTimers();

    expect(res.status).toBe(503);
  });
});
