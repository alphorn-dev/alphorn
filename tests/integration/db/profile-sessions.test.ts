import { nanoid } from "nanoid";
import { expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock("next/headers", () => ({ headers: async () => state.headers }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { signOutOtherSessions } from "@/app/(dashboard)/profile/actions";

const PASSWORD = "correct-horse-battery-1";
const cookieOf = (h: Headers) => new Headers({ cookie: h.getSetCookie().map((c) => c.split(";")[0]).join("; ") });

/** A user with `n` sessions; the request headers are those of the first. */
async function userWithSessions(n: number) {
  const email = `u_${nanoid(8).toLowerCase()}@example.com`;
  const { headers, response } = await auth.api.signUpEmail({ body: { email, password: PASSWORD, name: "U" }, returnHeaders: true });
  state.headers = cookieOf(headers);
  const current = (await auth.api.getSession({ headers: state.headers }))!.session.id;
  for (let i = 1; i < n; i++) await auth.api.signInEmail({ body: { email, password: PASSWORD } });
  return { userId: response.user.id, current };
}
const ids = async (userId: string) => (await prisma.session.findMany({ where: { userId }, select: { id: true } })).map((s) => s.id);

it("signs out one other session, then all others", async () => {
  const { userId, current } = await userWithSessions(4);
  const target = (await ids(userId)).find((id) => id !== current)!;
  expect(await signOutOtherSessions(target)).toMatchObject({ ok: true });
  expect(await ids(userId)).toHaveLength(3);
  expect(await ids(userId)).not.toContain(target);
  await signOutOtherSessions();
  expect(await ids(userId)).toEqual([current]);
});

it("never touches the current session or another user's", async () => {
  const stranger = await userWithSessions(1);
  const { userId, current } = await userWithSessions(2);
  await signOutOtherSessions(current);
  await signOutOtherSessions(stranger.current);
  expect(await ids(userId)).toHaveLength(2);
  expect(await ids(stranger.userId)).toEqual([stranger.current]);
});

it("a password change signs out all other sessions, a failed one does not", async () => {
  const { userId, current } = await userWithSessions(3);
  await expect(
    auth.api.changePassword({ headers: state.headers, body: { currentPassword: "wrong-password-1", newPassword: "another-horse-battery-2" } }),
  ).rejects.toThrow();
  expect(await ids(userId)).toHaveLength(3);
  await auth.api.changePassword({ headers: state.headers, body: { currentPassword: PASSWORD, newPassword: "another-horse-battery-2" } });
  expect(await ids(userId)).toEqual([current]);
});
