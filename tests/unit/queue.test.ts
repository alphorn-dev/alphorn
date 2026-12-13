import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  start: vi.fn(),
  constructor: vi.fn(),
  on: vi.fn(),
}));

vi.mock("pg-boss", () => ({
  PgBoss: class MockPgBoss {
    constructor(options: unknown) {
      mocks.constructor(options);
    }

    async start() {
      return mocks.start();
    }

    on(event: string, listener: unknown) {
      mocks.on(event, listener);
    }
  },
}));

describe("getQueue", () => {
  beforeEach(() => {
    mocks.start.mockReset();
    mocks.constructor.mockReset();
    mocks.on.mockReset();
    vi.resetModules();
    delete (globalThis as { pgBoss?: unknown }).pgBoss;
    delete (globalThis as { pgBossStarted?: boolean }).pgBossStarted;
    process.env.DATABASE_URL = "postgres://notifex:test@localhost:5432/notifex";
  });

  it("creates and starts the pg-boss singleton only once", async () => {
    const { getQueue } = await import("@/lib/queue");

    const first = await getQueue();
    const second = await getQueue();

    expect(first).toBe(second);
    expect(mocks.constructor).toHaveBeenCalledOnce();
    expect(mocks.start).toHaveBeenCalledOnce();
  });

  it("registers an error listener so pg-boss errors don't kill the worker loop", async () => {
    const { getQueue } = await import("@/lib/queue");
    await getQueue();
    expect(mocks.on).toHaveBeenCalledWith("error", expect.any(Function));
  });

  it("logs pg-boss warnings without their data (SQL values)", async () => {
    const { getQueue } = await import("@/lib/queue");
    const { logger } = await import("@/lib/logger");
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    await getQueue();
    const listener = mocks.on.mock.calls.find(([event]) => event === "warning")![1] as (w: unknown) => void;
    listener({ message: "Warning: slow query", data: { sql: "SELECT secret", values: ["x"] } });
    expect(warn).toHaveBeenCalledWith({ component: "queue" }, "pg-boss warning: Warning: slow query");
    expect(JSON.stringify(warn.mock.calls)).not.toContain("secret");
  });
});
