import { nanoid } from "nanoid";
import { expect, it } from "vitest";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";

// invite-member reads only the body and falls back to the active project, so a project id in the
// URL must not hide the active one from the two-factor check (targetOrgIds in src/lib/auth).
it("checks the active project when the URL names another one", async () => {
  const email = `u_${nanoid(8).toLowerCase()}@example.com`;
  const { headers, response } = await auth.api.signUpEmail({
    body: { email, password: "correct-horse-battery-1", name: "U" },
    returnHeaders: true,
  });
  const cookie = headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const org = (slug: string) =>
    prisma.organization.create({
      data: {
        id: nanoid(), name: slug, slug: `${slug}-${nanoid(6).toLowerCase()}`, createdAt: new Date(),
        members: { create: { id: nanoid(), userId: response.user.id, role: "owner", createdAt: new Date() } },
      },
    });
  const [locked, open] = [await org("locked"), await org("open")];
  await prisma.session.updateMany({ where: { userId: response.user.id }, data: { activeOrganizationId: locked.id } });
  await prisma.organizationSettings.create({ data: { organizationId: locked.id, requireTwoFactor: true } });

  const base = process.env.BETTER_AUTH_URL ?? "http://localhost:3000";
  const res = await auth.handler(
    new Request(`${base}/api/auth/organization/invite-member?organizationId=${open.id}`, {
      method: "POST",
      headers: { cookie, origin: base, "content-type": "application/json" },
      body: JSON.stringify({ email: "guest@example.com", role: "member" }),
    }),
  );

  expect(await res.json()).toMatchObject({ message: "Two-factor authentication is required for this project" });
  expect(res.status).toBe(403);
  expect(await prisma.invitation.count({ where: { organizationId: locked.id } })).toBe(0);
});
