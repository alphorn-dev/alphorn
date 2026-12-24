import { nanoid } from "nanoid";
import { describe, expect, it, vi } from "vitest";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import type { AuditLogUncheckedCreateInput } from "@/generated/prisma/models";
import { actorLabel } from "@/lib/audit-catalog";

// Real auth chain: the session cookie is served through a mocked next/headers.
const req = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock("next/headers", () => ({ headers: async () => req.headers, cookies: async () => ({}) }));

import { getAuditLogPage } from "@/app/(dashboard)/settings/audit-actions";

const PASSWORD = "correct-horse-battery-1";

async function signUp() {
  const { headers, response } = await auth.api.signUpEmail({
    body: { email: `u_${nanoid(8).toLowerCase()}@example.com`, password: PASSWORD, name: `Name ${nanoid(5)}` },
    returnHeaders: true,
  });
  const cookie = new Headers({
    cookie: headers.getSetCookie().map((c) => c.split(";")[0]).join("; "),
  });
  return { userId: response.user.id, name: response.user.name, headers: cookie };
}

async function project() {
  const owner = await signUp();
  const org = await auth.api.createOrganization({
    body: { name: "P", slug: `p-${nanoid(8).toLowerCase()}` },
    headers: owner.headers,
  });
  await auth.api.setActiveOrganization({ body: { organizationId: org!.id }, headers: owner.headers });
  return { orgId: org!.id, owner };
}

async function row(orgId: string, data: Partial<AuditLogUncheckedCreateInput> = {}) {
  return prisma.auditLog.create({
    data: { organizationId: orgId, actorType: "system", actorLabel: "GitHub", action: "github.connect", ...data },
  });
}

describe("getAuditLogPage", () => {
  it("returns only the caller's project rows", async () => {
    const a = await project();
    const b = await project();
    await row(a.orgId, { targetName: "mine" });
    await row(b.orgId, { targetName: "theirs" });

    req.headers = a.owner.headers;
    const page = await getAuditLogPage({});
    expect(page.rows.map((r) => r.targetName)).toEqual(["mine"]);
  });

  it("refuses a plain member", async () => {
    const { orgId } = await project();
    await row(orgId);
    const member = await signUp();
    await prisma.member.create({
      data: { id: nanoid(), organizationId: orgId, userId: member.userId, role: "member", createdAt: new Date() },
    });
    await auth.api.setActiveOrganization({ body: { organizationId: orgId }, headers: member.headers });

    req.headers = member.headers;
    await expect(getAuditLogPage({})).rejects.toThrow("Permission denied");
  });

  it("paginates by cursor, newest first", async () => {
    const { orgId, owner } = await project();
    for (let i = 0; i < 60; i++) await row(orgId, { targetName: `t${i}` });

    req.headers = owner.headers;
    const first = await getAuditLogPage({});
    expect(first.rows).toHaveLength(50);
    expect(first.rows[0].targetName).toBe("t59");
    expect(first.nextCursor).toBe(first.rows[49].id);

    const second = await getAuditLogPage({ cursor: first.nextCursor! });
    expect(second.rows.map((r) => r.targetName)).toEqual(
      Array.from({ length: 10 }, (_, i) => `t${9 - i}`),
    );
    expect(second.nextCursor).toBeNull();
  });

  it("filters by action and actor", async () => {
    const { orgId, owner } = await project();
    await row(orgId, { action: "webhook.create", actorType: "user", actorUserId: owner.userId, actorLabel: null });
    await row(orgId, { action: "webhook.delete", actorType: "admin", actorLabel: "Alphorn admin" });
    await row(orgId, { action: "webhook.delete", actorType: "system", actorLabel: "Paddle" });

    req.headers = owner.headers;
    const byAction = await getAuditLogPage({ action: "webhook.delete" });
    expect(byAction.rows).toHaveLength(2);
    expect((await getAuditLogPage({ actor: owner.userId })).rows.map((r) => r.action)).toEqual(["webhook.create"]);
    expect((await getAuditLogPage({ actor: "admin" })).rows.map((r) => r.actorType)).toEqual(["admin"]);
    expect((await getAuditLogPage({ actor: "system" })).rows.map((r) => r.actorLabel)).toEqual(["Paddle"]);
    expect((await getAuditLogPage({ action: "webhook.delete", actor: "system" })).rows).toHaveLength(1);
  });

  it("rejects unknown filters", async () => {
    const { owner } = await project();
    req.headers = owner.headers;
    await expect(getAuditLogPage({ action: "nope" as never })).rejects.toThrow();
    await expect(getAuditLogPage({ cursor: "not-a-uuid" })).rejects.toThrow();
  });

  it("keeps rows of a deleted user, labelled 'Deleted user'", async () => {
    const { orgId, owner } = await project();
    const gone = await signUp();
    await row(orgId, { actorType: "user", actorUserId: gone.userId, actorLabel: null });
    await row(orgId, { actorType: "user", actorUserId: owner.userId, actorLabel: null });
    await prisma.user.delete({ where: { id: gone.userId } });

    req.headers = owner.headers;
    const { rows } = await getAuditLogPage({});
    expect(rows.map((r) => actorLabel(r)).sort()).toEqual(["Deleted user", owner.name].sort());
    expect(rows.find((r) => actorLabel(r) === "Deleted user")!.actorUserId).toBeNull();
  });
});
