import { nanoid } from "nanoid";
import { describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock("next/headers", () => ({ headers: async () => state.headers }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

// Billing (hosted) is on when Paddle is configured; env must be set before
// paddleEnv's cache is first read.
process.env.PADDLE_API_KEY = "pdl_test_api_key";
process.env.PADDLE_WEBHOOK_SECRET = "pdl_test_webhook_secret";
process.env.PADDLE_PRICE_ID_PRO = "pri_test_pro";
process.env.PADDLE_PRICE_ID_BUSINESS = "pri_test_business";
process.env.PADDLE_PRICE_ID_MESSAGE_PACK = "pri_test_pack";
process.env.NEXT_PUBLIC_PADDLE_CLIENT_TOKEN = "test_client_token";

const { auth } = await import("@/lib/auth");
const { prisma } = await import("@/lib/db");
const { transferOwnership } = await import("@/app/(dashboard)/settings/members-actions");

async function signUp() {
  const { headers } = await auth.api.signUpEmail({
    body: { email: `u_${nanoid(8).toLowerCase()}@example.com`, password: "correct-horse-battery-1", name: "U" },
    returnHeaders: true,
  });
  return new Headers({ cookie: headers.getSetCookie().map((c) => c.split(";")[0]).join("; ") });
}

const create = (headers: Headers) =>
  auth.api.createOrganization({ body: { name: "P", slug: `p-${nanoid(8).toLowerCase()}` }, headers });

describe("free project limit (hosted)", () => {
  it("allows 3 free projects per owner, and more once one is paid", async () => {
    const headers = await signUp();
    const [first] = [await create(headers), await create(headers), await create(headers)];

    await expect(create(headers)).rejects.toMatchObject({ status: "FORBIDDEN" });

    await prisma.subscription.update({
      where: { organizationId: first!.id },
      data: { plan: "pro", status: "active" },
    });
    expect(await create(headers)).toMatchObject({ name: "P" });
  });

  it("counts only projects the user owns", async () => {
    const other = await signUp();
    const org = await create(other);
    const headers = await signUp();
    const me = await auth.api.getSession({ headers });
    await prisma.member.create({
      data: { id: nanoid(), organizationId: org!.id, userId: me!.user.id, role: "admin", createdAt: new Date() },
    });

    for (let i = 0; i < 3; i++) await create(headers);
    await expect(create(headers)).rejects.toMatchObject({ status: "FORBIDDEN" });
  });

  // Better Auth accepts role lists and stores "owner,member", which no exact role check matches.
  it.each([[["owner", "member"]], ["owner,member"], ["superuser"]])("refuses the role %j", async (role) => {
    const headers = await signUp();
    const org = await create(headers);
    const member = await prisma.member.findFirstOrThrow({ where: { organizationId: org!.id } });

    await expect(
      auth.api.updateMemberRole({ headers, body: { organizationId: org!.id, memberId: member.id, role } }),
    ).rejects.toMatchObject({ status: "BAD_REQUEST" });
    await expect(
      auth.api.createInvitation({ headers, body: { organizationId: org!.id, email: "i@example.com", role: role as "member" } }),
    ).rejects.toMatchObject({ status: "BAD_REQUEST" });

    expect((await prisma.member.findUniqueOrThrow({ where: { id: member.id } })).role).toBe("owner");
    expect(await prisma.invitation.count()).toBe(0);
  });

  it("holds when projects are created in parallel", async () => {
    const headers = await signUp();
    await create(headers);
    const results = await Promise.allSettled(Array.from({ length: 5 }, () => create(headers)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(2);
    expect(await prisma.organization.count()).toBe(3);
  });

  /** A project of a fresh owner with an admin who owns `owned` free projects. */
  async function withAdmin(owned: number) {
    const owner = await signUp();
    const org = (await create(owner))!;
    const admin = await signUp();
    for (let i = 0; i < owned; i++) await create(admin);
    const userId = (await auth.api.getSession({ headers: admin }))!.user.id;
    const memberId = nanoid();
    await prisma.member.create({ data: { id: memberId, organizationId: org.id, userId, role: "admin" } });
    state.headers = owner;
    const owners = async () =>
      (await prisma.member.findMany({ where: { organizationId: org.id, role: "owner" } })).map((m) => m.id === memberId);
    return { owner, admin, orgId: org.id, memberId, userId, owners };
  }

  it("applies to the new owner of a transferred project, unless it is paid", async () => {
    const p = await withAdmin(3);
    expect(await transferOwnership(p.memberId)).toMatchObject({ ok: false, error: expect.stringContaining("already owns 3 projects") });
    expect(await p.owners()).toEqual([false]);

    await prisma.subscription.update({ where: { organizationId: p.orgId }, data: { plan: "pro", status: "active" } });
    expect(await transferOwnership(p.memberId)).toMatchObject({ ok: true });
    expect(await p.owners()).toEqual([true]);
  });

  it("applies to a member promoted to owner and to an owner invitation", async () => {
    const p = await withAdmin(3);
    const promote = () =>
      auth.api.updateMemberRole({ headers: p.owner, body: { organizationId: p.orgId, memberId: p.memberId, role: "owner" } });
    await expect(promote()).rejects.toMatchObject({ status: "FORBIDDEN" });
    expect(await p.owners()).toEqual([false]);

    await prisma.member.delete({ where: { id: p.memberId } });
    const { email } = await prisma.user.findUniqueOrThrow({ where: { id: p.userId } });
    const invitation = (await auth.api.createInvitation({
      headers: p.owner,
      body: { organizationId: p.orgId, email, role: "owner" },
    })) as { id: string };
    await expect(
      auth.api.acceptInvitation({ headers: p.admin, body: { invitationId: invitation.id } }),
    ).rejects.toMatchObject({ status: "FORBIDDEN" });
    expect(await p.owners()).toEqual([false]);
  });

  it("two transfers in parallel leave one owner", async () => {
    const p = await withAdmin(0);
    const second = await signUp();
    const secondId = nanoid();
    await prisma.member.create({
      data: { id: secondId, organizationId: p.orgId, userId: (await auth.api.getSession({ headers: second }))!.user.id, role: "admin" },
    });
    const results = await Promise.all([transferOwnership(p.memberId), transferOwnership(secondId)]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(await p.owners()).toHaveLength(1);
  });
});
