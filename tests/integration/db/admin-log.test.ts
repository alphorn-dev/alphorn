import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nanoid } from "nanoid";
import { prisma } from "@/lib/db";

const state = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock("next/headers", () => ({ headers: async () => state.headers }));

import { auth } from "@/lib/auth";
import { adminLogFilterSchema, getAdminLogPage } from "@/lib/admin/admin-log";
import { loadAdminLog } from "@/app/admin/log/actions";

type Seed = { action?: string; targetType?: string; targetId?: string; targetName?: string | null };

async function seed(rows: Seed[]) {
  // One INSERT: uuidv7() is monotonic within it, so ids follow the array order.
  await prisma.adminAction.createMany({
    data: rows.map((r, i) => ({
      adminUserId: "usr_admin",
      adminEmail: "admin@example.com",
      action: r.action ?? "subscription.plan.update",
      targetType: r.targetType ?? "project",
      targetId: r.targetId ?? "org_1",
      targetName: r.targetName === undefined ? `row ${i}` : r.targetName,
      metadata: { plan: "pro" },
    })),
  });
}

beforeEach(async () => {
  // AdminAction has no foreign key, so the shared TRUNCATE does not reach it.
  await prisma.adminAction.deleteMany();
  state.headers = new Headers();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("getAdminLogPage", () => {
  it("lists the newest first", async () => {
    await seed([{}, {}, {}]);
    const { rows, nextCursor } = await getAdminLogPage({});
    expect(rows.map((r) => r.targetName)).toEqual(["row 2", "row 1", "row 0"]);
    expect(rows[0]).toMatchObject({ adminEmail: "admin@example.com", metadata: { plan: "pro" } });
    expect(nextCursor).toBeNull();
  });

  it("pages with the cursor without duplicates or gaps", async () => {
    await seed(Array.from({ length: 120 }, () => ({})));
    const all = (await prisma.adminAction.findMany({ select: { id: true }, orderBy: { id: "desc" } })).map((r) => r.id);

    const seen: string[] = [];
    const sizes: number[] = [];
    let cursor: string | undefined;
    do {
      const page = await getAdminLogPage({ cursor });
      seen.push(...page.rows.map((r) => r.id));
      sizes.push(page.rows.length);
      cursor = page.nextCursor ?? undefined;
    } while (cursor);

    expect(sizes).toEqual([50, 50, 20]);
    expect(seen).toEqual(all);
  });

  it("filters by action", async () => {
    await seed([{ action: "admin.user.lock" }, {}, { action: "admin.user.lock" }]);
    const { rows } = await getAdminLogPage({ action: "admin.user.lock" });
    expect(rows.map((r) => r.targetName)).toEqual(["row 2", "row 0"]);
  });

  it("filters by target type and id", async () => {
    await seed([
      { targetType: "project", targetId: "abc" },
      { targetType: "user", targetId: "abc" },
      { targetType: "project", targetId: "other" },
    ]);
    expect((await getAdminLogPage({ target: "project:abc" })).rows.map((r) => r.targetName)).toEqual(["row 0"]);
    expect((await getAdminLogPage({ target: "user:abc" })).rows.map((r) => r.targetName)).toEqual(["row 1"]);
  });

  it("marks targets that no longer exist", async () => {
    await prisma.organization.create({ data: { id: "org_live", name: "Live" } });
    await prisma.user.create({ data: { id: "usr_live", name: "Live", email: "live@example.test" } });
    await seed([
      { targetType: "project", targetId: "org_live" },
      { targetType: "project", targetId: "org_gone" },
      { targetType: "user", targetId: "usr_live" },
      { targetType: "user", targetId: "usr_gone" },
      // Same id, other type: existence is checked per type.
      { targetType: "user", targetId: "org_live" },
    ]);
    const { rows } = await getAdminLogPage({});
    expect(rows.map((r) => [r.targetType, r.targetId, r.targetExists])).toEqual([
      ["user", "org_live", false],
      ["user", "usr_gone", false],
      ["user", "usr_live", true],
      ["project", "org_gone", false],
      ["project", "org_live", true],
    ]);
  });

  it("falls back to no filter for invalid values", async () => {
    expect(
      adminLogFilterSchema.parse({ action: "drop.table", target: "group:abc", extra: "x" }),
    ).toEqual({});
    expect(adminLogFilterSchema.parse({ action: ["admin.user.lock", "admin.user.unlock"], target: "project:" })).toEqual(
      {},
    );
    expect(adminLogFilterSchema.parse({ target: "user:a:b" })).toEqual({});

    await seed([{}, { action: "admin.user.lock", targetId: "x" }]);
    const { rows } = await getAdminLogPage({ action: "nope" as never, target: "project" });
    expect(rows).toHaveLength(2);
  });

  it("rejects a malformed cursor", async () => {
    await expect(getAdminLogPage({ cursor: "not-a-uuid" })).rejects.toThrow();
  });
});

describe("loadAdminLog", () => {
  async function signIn(): Promise<{ userId: string; email: string }> {
    const email = `log_${nanoid(8).toLowerCase()}@example.com`;
    const { headers, response } = await auth.api.signUpEmail({
      body: { email, password: "correct-horse-battery-1", name: "A" },
      returnHeaders: true,
    });
    state.headers = new Headers({
      cookie: headers.getSetCookie().map((c) => c.split(";")[0]).join("; "),
    });
    return { userId: response.user.id, email };
  }

  async function digest(run: () => Promise<unknown>) {
    try {
      await run();
      return "proceeds";
    } catch (err) {
      const d = (err as { digest?: unknown }).digest;
      if (typeof d !== "string") throw err;
      return d.startsWith("NEXT_HTTP_ERROR_FALLBACK;404") ? "notFound" : d.split(";").slice(0, 3).join(";");
    }
  }

  it("refuses a signed-in user who is not an instance admin", async () => {
    await seed([{}]);
    await signIn();
    vi.stubEnv("INSTANCE_ADMIN_EMAILS", "someone_else@example.com");
    expect(await digest(() => loadAdminLog({}))).toBe("notFound");
  });

  it("refuses a request without a session", async () => {
    expect(await digest(() => loadAdminLog({}))).not.toBe("proceeds");
  });

  it("returns the log to an instance admin with a second factor", async () => {
    await seed([{}]);
    const { userId, email } = await signIn();
    vi.stubEnv("INSTANCE_ADMIN_EMAILS", email);
    await prisma.user.update({ where: { id: userId }, data: { emailVerified: true, twoFactorEnabled: true } });
    await prisma.session.updateMany({ where: { userId }, data: { secondFactorAt: new Date() } });

    const page = await loadAdminLog({});
    expect(page.rows).toHaveLength(1);
  });
});
