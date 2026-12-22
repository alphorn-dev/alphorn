import { beforeEach, describe, expect, it, vi } from "vitest";
import { nanoid } from "nanoid";
import { prisma } from "@/lib/db";

const mocks = vi.hoisted(() => ({ billing: false, healthTimeout: false }));
vi.mock("@/lib/billing/paddle", () => ({ isBillingEnabled: () => mocks.billing }));
vi.mock("@/lib/health", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/health")>();
  return {
    hasStalledDeliveries: () =>
      mocks.healthTimeout ? Promise.reject(new Error("timeout")) : actual.hasStalledDeliveries(),
  };
});

import {
  getAdminOverview,
  getProjectDetail,
  getUserDetail,
  searchProjects,
  searchTermSchema,
  searchUsers,
} from "@/lib/admin/queries";

// Values that must never appear in any admin query result.
const SECRETS = {
  title: "SECRET-message-title",
  message: "SECRET-message-body",
  payload: "SECRET-payload-value",
  header: "SECRET-header-value",
  channelToken: "SECRET-channel-token",
  apiKeyHash: "SECRET-api-key-hash",
  totp: "SECRET-totp-secret",
  backupCodes: "SECRET-backup-codes",
  accessToken: "SECRET-oauth-access",
  refreshToken: "SECRET-oauth-refresh",
  idToken: "SECRET-oauth-id",
  password: "SECRET-password-hash",
  sessionToken: "SECRET-session-token",
  ip: "203.0.113.77",
  publicKey: "SECRET-passkey-public-key",
  paddleSubscriptionId: "SECRET-paddle-sub",
};

async function seed() {
  const suffix = nanoid(8);
  const user = await prisma.user.create({
    data: {
      id: `usr_${suffix}`,
      name: `Zelda Tester ${suffix}`,
      email: `zelda-${suffix}@example.test`,
      twoFactorEnabled: true,
    },
  });
  const org = await prisma.organization.create({
    data: { id: `org_${suffix}`, name: `Hyrule Castle ${suffix}`, slug: `hyrule-${suffix}` },
  });
  await prisma.member.create({
    data: { id: `mem_${suffix}`, organizationId: org.id, userId: user.id, role: "owner" },
  });
  await prisma.twoFactor.create({
    data: { id: `tf_${suffix}`, userId: user.id, secret: SECRETS.totp, backupCodes: SECRETS.backupCodes },
  });
  await prisma.account.create({
    data: {
      id: `acc_${suffix}`,
      accountId: "oauth-account",
      providerId: "github",
      userId: user.id,
      accessToken: SECRETS.accessToken,
      refreshToken: SECRETS.refreshToken,
      idToken: SECRETS.idToken,
      password: SECRETS.password,
    },
  });
  await prisma.session.create({
    data: {
      id: `ses_${suffix}`,
      userId: user.id,
      token: SECRETS.sessionToken,
      ipAddress: SECRETS.ip,
      userAgent: "agent",
      expiresAt: new Date(Date.now() + 3_600_000),
    },
  });
  await prisma.session.create({
    data: {
      id: `ses_old_${suffix}`,
      userId: user.id,
      token: `${SECRETS.sessionToken}-expired`,
      expiresAt: new Date(Date.now() - 3_600_000),
    },
  });
  await prisma.passkey.create({
    data: {
      id: `pk_${suffix}`,
      userId: user.id,
      publicKey: SECRETS.publicKey,
      credentialID: "cred",
      counter: 0,
      deviceType: "singleDevice",
      backedUp: false,
    },
  });
  const webhook = await prisma.webhook.create({
    data: {
      id: `wh_${suffix}`,
      name: "Hook",
      apiKeyHash: SECRETS.apiKeyHash,
      apiKeyPrefix: "alp_test",
      publicId: nanoid(12),
      organizationId: org.id,
    },
  });
  await prisma.webhook.create({
    data: {
      id: `whd_${suffix}`,
      name: "Deleted hook",
      apiKeyHash: `${SECRETS.apiKeyHash}-deleted`,
      apiKeyPrefix: "alp_test",
      publicId: nanoid(12),
      organizationId: org.id,
      deletedAt: new Date(),
    },
  });
  const channel = await prisma.channel.create({
    data: {
      id: `ch_${suffix}`,
      name: "Chan",
      type: "slack",
      config: { token: SECRETS.channelToken },
      publicId: nanoid(12),
      organizationId: org.id,
    },
  });
  const message = await prisma.message.create({
    data: {
      webhookId: webhook.id,
      organizationId: org.id,
      title: SECRETS.title,
      message: SECRETS.message,
      payload: { secret: SECRETS.payload },
      headers: { "x-secret": SECRETS.header },
    },
  });
  const delivery = await prisma.delivery.create({
    data: { messageId: message.id, channelId: channel.id, status: "DELIVERED" },
  });
  await prisma.usageCounter.create({
    data: { organizationId: org.id, hour: new Date(Date.now() - 2 * 3_600_000), count: 7 },
  });
  await prisma.usageCounter.create({
    data: { organizationId: org.id, hour: new Date(Date.now() - 10 * 86_400_000), count: 5 },
  });
  await prisma.subscription.upsert({
    where: { organizationId: org.id },
    create: { organizationId: org.id, plan: "pro", paddleSubscriptionId: SECRETS.paddleSubscriptionId },
    update: { plan: "pro", paddleSubscriptionId: SECRETS.paddleSubscriptionId, overrideChannelLimit: -1 },
  });
  await prisma.subscriptionEvent.create({
    data: { organizationId: org.id, type: "created", toPlan: "pro", occurredAt: new Date() },
  });
  await prisma.paddleEvent.create({ data: { id: `evt_${suffix}`, type: "x", error: "boom" } });
  return { user, org, delivery };
}

// Effectively free: a cancelled Paddle subscription past its period end, a manual plan past its end date.
async function seedLapsedPro() {
  const past = new Date(Date.now() - 86_400_000);
  await prisma.organization.create({ data: { id: "org_cancelled", name: "Cancelled" } });
  await prisma.subscription.update({
    where: { organizationId: "org_cancelled" },
    data: { plan: "pro", status: "cancelled", paddleSubscriptionId: "sub_cancelled", currentPeriodEnd: past },
  });
  await prisma.organization.create({ data: { id: "org_expired", name: "Expired" } });
  await prisma.subscription.update({ where: { organizationId: "org_expired" }, data: { plan: "pro", manualPlanExpiresAt: past } });
}

function expectNoSecrets(result: unknown) {
  const json = JSON.stringify(result);
  for (const [name, value] of Object.entries(SECRETS)) {
    expect(json, `result leaks ${name}`).not.toContain(value);
  }
}

beforeEach(() => {
  mocks.billing = false;
  mocks.healthTimeout = false;
});

describe("admin queries", () => {
  it("finds projects by name (case-insensitive), slug and id", async () => {
    const { org } = await seed();
    await prisma.organization.create({ data: { id: "org_other", name: "Mordor", slug: "mordor" } });

    for (const q of ["hyrule castle", org.slug!.toUpperCase(), org.id]) {
      const found = await searchProjects(q);
      expect(found.map((p) => p.id), q).toEqual([org.id]);
    }
    expect((await searchProjects("")).map((p) => p.id).sort()).toEqual(["org_other", org.id].sort());
    expect((await searchProjects(org.id))[0].plan).toBe("pro");
    expect(await searchProjects("nothing-like-this")).toEqual([]);
  });

  it("finds users by email, name and id", async () => {
    const { user } = await seed();
    await prisma.user.create({ data: { id: "usr_other", name: "Gandalf", email: "gandalf@example.test" } });

    for (const q of [user.email.toUpperCase(), "zelda tester", user.id]) {
      const found = await searchUsers(q);
      expect(found.map((u) => u.id), q).toEqual([user.id]);
    }
    expect(await searchUsers("nothing-like-this")).toEqual([]);
  });

  it("overview counts totals without soft-deleted rows, usage, and deliveries by status", async () => {
    await seed();
    const o = await getAdminOverview();

    expect(o.totals).toEqual({ users: 1, projects: 1, webhooks: 1, channels: 1 });
    expect(o.messages).toEqual({ last24h: 7, last30d: 12 });
    expect(o.deliveries24h).toEqual({ DELIVERED: 1 });
    expect(o.queue).toBe("ok");
    expect(o.hosted).toBeNull();
    expectNoSecrets(o);
  });

  it("overview reports a stalled queue", async () => {
    const { delivery } = await seed();
    await prisma.delivery.update({ where: { id: delivery.id }, data: { status: "PENDING" } });
    await prisma.$executeRaw`UPDATE "Delivery" SET "createdAt" = now() - interval '1 hour', "updatedAt" = now() - interval '1 hour'`;

    expect((await getAdminOverview()).queue).toBe("stalled");
  });

  it("overview shows the queue as unknown when the stalled check times out, counts still load", async () => {
    await seed();
    mocks.healthTimeout = true;
    const o = await getAdminOverview();
    expect(o.queue).toBe("unknown");
    expect(o.totals).toEqual({ users: 1, projects: 1, webhooks: 1, channels: 1 });
  });

  it("overview adds projects per plan and Paddle errors only when billing is enabled", async () => {
    await seed();
    await prisma.organization.create({ data: { id: "org_free", name: "Free" } });
    await seedLapsedPro();
    await prisma.paddleEvent.create({
      data: { id: "evt_week", type: "x", error: "week", createdAt: new Date(Date.now() - 8 * 86_400_000) },
    });
    await prisma.paddleEvent.create({
      data: { id: "evt_old", type: "x", error: "old", createdAt: new Date(Date.now() - 31 * 86_400_000) },
    });
    await prisma.paddleEvent.create({ data: { id: "evt_fine", type: "x" } });

    mocks.billing = true;
    const o = await getAdminOverview();
    expect(o.hosted).toEqual({
      projectsPerPlan: [
        { name: "free", count: 3 },
        { name: "pro", count: 1 },
      ],
      paddleErrors30d: 2,
    });
    expectNoSecrets(o);
  });

  it("project list and detail show the effective plan", async () => {
    await seedLapsedPro();
    for (const id of ["org_cancelled", "org_expired"]) {
      expect((await searchProjects(id))[0].plan, id).toBe("free");
    }
    mocks.billing = true;
    const d = await getProjectDetail("org_expired");
    expect(d!.billing!.subscription).toMatchObject({ plan: "pro", effectivePlan: "free", paddleManaged: false });
  });

  it("project detail has members, counts, usage and no billing parts when billing is off", async () => {
    const { org, user } = await seed();
    const d = await getProjectDetail(org.id);

    expect(d).not.toBeNull();
    expect(d!.members).toEqual([
      { userId: user.id, name: user.name, email: user.email, role: "owner" },
    ]);
    expect(d!.counts).toEqual({ webhooks: 1, channels: 1 });
    expect(d!.usage).toEqual({ last24h: 7, last30d: 12 });
    expect(d!.billing).toBeNull();
    expect(await getProjectDetail("org_missing")).toBeNull();
    expectNoSecrets(d);
  });

  it("project detail has limits and subscription events when billing is enabled", async () => {
    const { org } = await seed();
    mocks.billing = true;
    const d = await getProjectDetail(org.id);

    expect(d!.billing!.subscription).toMatchObject({ plan: "pro", paddleManaged: true });
    expect(d!.billing!.limits).toEqual({ messages: 25000, webhooks: 15, channels: null, retentionDays: 30 });
    expect(d!.billing!.events).toHaveLength(1);
    expect(d!.billing!.events[0]).toMatchObject({ type: "created", toPlan: "pro" });
    expectNoSecrets(d);
  });

  it("user detail has memberships and the active session count, never IP addresses", async () => {
    const { org, user } = await seed();
    const d = await getUserDetail(user.id);

    expect(d).toMatchObject({ id: user.id, email: user.email, twoFactorEnabled: true, activeSessions: 1, passkeys: 1 });
    expect(d!.memberships).toEqual([{ organizationId: org.id, name: org.name, role: "owner" }]);
    expect(await getUserDetail("usr_missing")).toBeNull();
    expectNoSecrets(d);
  });

  it("no query result contains message content, channel config or key material", async () => {
    const { org, user } = await seed();
    mocks.billing = true;
    const results = [
      await getAdminOverview(),
      await searchProjects(""),
      await searchProjects("hyrule"),
      await searchUsers(""),
      await searchUsers("zelda"),
      await getProjectDetail(org.id),
      await getUserDetail(user.id),
    ];
    for (const r of results) expectNoSecrets(r);
  });
});

describe("searchTermSchema", () => {
  // ?q=a&q=b arrives as an array and used to crash the page on .trim().
  it.each([["acme", "acme"], [["a", "b"], ""], [undefined, ""], ["x".repeat(201), ""]])("%j -> %j", (input, term) => {
    expect(searchTermSchema.parse(input)).toBe(term);
  });
});
