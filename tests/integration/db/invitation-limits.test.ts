import { nanoid } from "nanoid";
import { describe, expect, it } from "vitest";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";

const PASSWORD = "correct-horse-battery-1";

async function signUp() {
  const email = `u_${nanoid(8).toLowerCase()}@example.com`;
  const { headers, response } = await auth.api.signUpEmail({
    body: { email, password: PASSWORD, name: "U" },
    returnHeaders: true,
  });
  return {
    email,
    userId: response.user.id,
    headers: new Headers({ cookie: headers.getSetCookie().map((c) => c.split(";")[0]).join("; ") }),
  };
}

async function project() {
  const owner = await signUp();
  const org = await auth.api.createOrganization({
    body: { name: "P", slug: `p-${nanoid(8).toLowerCase()}` },
    headers: owner.headers,
  });
  return { owner, orgId: org!.id };
}

const invite = (headers: Headers, organizationId: string, email = `i_${nanoid(8).toLowerCase()}@example.com`, resend = false) =>
  auth.api.createInvitation({ headers, body: { organizationId, email, role: "member", resend } });

const setCount = (key: string, count: number) =>
  prisma.rateLimit.upsert({
    where: { key },
    create: { id: nanoid(), key, count, lastRequest: BigInt(Date.now()) },
    update: { count },
  });

describe("invitation limits", () => {
  it("lets a dozen people be invited at once, then stops one sender's invitations and resends", async () => {
    const { owner, orgId } = await project();
    for (let i = 0; i < 12; i++) await invite(owner.headers, orgId, `t${i}@example.com`);

    await setCount(`app:inviteUser:${owner.userId}`, 30);
    await expect(invite(owner.headers, orgId)).rejects.toMatchObject({ status: "TOO_MANY_REQUESTS" });
    await expect(invite(owner.headers, orgId, "t1@example.com", true)).rejects.toMatchObject({ status: "TOO_MANY_REQUESTS" });
    expect(await prisma.invitation.count()).toBe(12);
  });

  it("limits a project over all its admins, and callers without the right to invite do not count", async () => {
    const { owner, orgId } = await project();
    const stranger = await signUp();
    await expect(invite(stranger.headers, orgId)).rejects.toMatchObject({ statusCode: 400 });
    expect(await prisma.rateLimit.count({ where: { key: { startsWith: "app:invite" } } })).toBe(0);

    await setCount(`app:inviteProject:${orgId}`, 60);
    await expect(invite(owner.headers, orgId)).rejects.toMatchObject({ status: "TOO_MANY_REQUESTS" });
  });

  it("refuses a user name longer than 100 characters", async () => {
    const { headers } = await signUp();
    const update = (name: string) => auth.api.updateUser({ headers, body: { name } });
    await expect(update("n".repeat(101))).rejects.toMatchObject({ status: "BAD_REQUEST" });
    await update("n".repeat(100));
    await expect(
      auth.api.signUpEmail({ body: { email: "long@example.com", password: PASSWORD, name: "n".repeat(101) } }),
    ).rejects.toMatchObject({ status: "BAD_REQUEST" });
  });
});
