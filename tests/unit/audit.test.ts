import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  headers: vi.fn(),
  logError: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ prisma: { auditLog: { create: mocks.create } } }));
vi.mock("next/headers", () => ({ headers: mocks.headers }));
vi.mock("@/lib/logger", () => {
  const log = { error: mocks.logError, info: vi.fn(), warn: vi.fn(), debug: vi.fn() };
  return { logger: { ...log, child: () => log } };
});

import { recordAudit } from "@/lib/audit";
import { actorLabel, AUDIT_ACTIONS } from "@/lib/audit-catalog";
import { security } from "@/lib/security";

const adminAction = vi.spyOn(security, "adminAction").mockResolvedValue(undefined);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.create.mockResolvedValue({});
  mocks.headers.mockRejectedValue(new Error("outside a request scope"));
});

const target = { type: "webhook", id: "w1", name: "Hook" };

describe("recordAudit", () => {
  it("does not throw on insert failure and logs no metadata", async () => {
    mocks.create.mockRejectedValue(new Error("db down"));
    await expect(
      recordAudit({
        orgId: "o1",
        actor: { type: "user", userId: "u1" },
        action: "member.invite",
        metadata: { email: "secret@example.com" },
        context: {},
      }),
    ).resolves.toBeUndefined();
    expect(mocks.logError).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(mocks.logError.mock.calls[0]);
    expect(logged).not.toContain("secret@example.com");
    expect(mocks.logError.mock.calls[0][0]).toMatchObject({
      component: "audit",
      orgId: "o1",
      action: "member.invite",
    });
  });

  it("forwards to Pulseward without metadata", async () => {
    await recordAudit({
      orgId: "o1",
      actor: { type: "user", userId: "u1" },
      action: "webhook.create",
      target,
      metadata: { email: "secret@example.com" },
      severity: "low",
      context: { ip: "1.2.3.4" },
    });
    expect(adminAction).toHaveBeenCalledTimes(1);
    const payload = adminAction.mock.calls[0][0];
    expect(payload).toEqual({
      userId: "u1",
      action: "webhook.create",
      target: "webhook:w1",
      severity: "low",
      attributes: undefined,
      ip: "1.2.3.4",
    });
    expect(JSON.stringify(payload)).not.toContain("secret@example.com");
    expect(mocks.create.mock.calls[0][0].data).toMatchObject({
      organizationId: "o1",
      actorType: "user",
      actorUserId: "u1",
      action: "webhook.create",
      targetType: "webhook",
      targetId: "w1",
      targetName: "Hook",
      ip: "1.2.3.4",
    });
  });

  // Without a proxy that overwrites X-Forwarded-For, the caller picks this text.
  it.each(["<b>not an ip</b>", "1.2.3.4, 5.6.7.8", ""])("stores no ip for %j", async (ip) => {
    await recordAudit({ orgId: "o1", actor: { type: "user", userId: "u1" }, action: "webhook.create", context: { ip } });
    expect(mocks.create.mock.calls[0][0].data.ip).toBeNull();
  });

  it("stores an IPv6 address", async () => {
    await recordAudit({ orgId: "o1", actor: { type: "user", userId: "u1" }, action: "webhook.create", context: { ip: "2001:db8::1" } });
    expect(mocks.create.mock.calls[0][0].data.ip).toBe("2001:db8::1");
  });

  it("never calls headers() when a context is given", async () => {
    await recordAudit({
      orgId: "o1",
      actor: { type: "system", label: "Paddle" },
      action: "webhook.create",
      context: {},
    });
    expect(mocks.headers).not.toHaveBeenCalled();
    const payload = adminAction.mock.calls[0][0];
    expect(payload).not.toHaveProperty("userId");
    expect(mocks.create.mock.calls[0][0].data).toMatchObject({
      actorType: "system",
      actorUserId: null,
      actorLabel: "Paddle",
    });
  });

  it("writes the row and does not throw when headers() throws and no context is given", async () => {
    await expect(
      recordAudit({
        orgId: "o1",
        actor: { type: "user", userId: "u1" },
        action: "webhook.create",
        target,
      }),
    ).resolves.toBeUndefined();
    expect(mocks.headers).toHaveBeenCalled();
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(mocks.create.mock.calls[0][0].data.ip).toBeNull();
  });

  it("stores admin rows without user id and forwards the admin id to Pulseward", async () => {
    await recordAudit({
      orgId: "o1",
      actor: { type: "admin", userId: "admin1" },
      action: "subscription.override.update",
      target: { type: "subscription", id: "o1" },
      context: {},
    });
    expect(mocks.create.mock.calls[0][0].data).toMatchObject({
      actorType: "admin",
      actorUserId: null,
      actorLabel: "Alphorn admin",
    });
    expect(adminAction.mock.calls[0][0]).toMatchObject({ userId: "admin1" });
  });

  it("lets pulseward overrides replace action and target and pass attributes", async () => {
    await recordAudit({
      orgId: "o1",
      actor: { type: "user", userId: "u1" },
      action: "member.role.update",
      target: { type: "member", id: "m1" },
      severity: "high",
      context: {},
      pulseward: {
        action: "/organization/update-member-role",
        target: "organization:o1",
        attributes: { role: "admin" },
      },
    });
    expect(adminAction.mock.calls[0][0]).toEqual({
      userId: "u1",
      action: "/organization/update-member-role",
      target: "organization:o1",
      severity: "high",
      attributes: { role: "admin" },
    });
  });
});

describe("audit catalog", () => {
  it("labels a user row without a user as Deleted user", () => {
    expect(actorLabel({ actorType: "user", actorUserId: null, actorLabel: null, actorUser: null })).toBe(
      "Deleted user",
    );
  });

  it("maps the other actor types", () => {
    expect(
      actorLabel({ actorType: "user", actorUserId: "u1", actorLabel: null, actorUser: { name: "Ada" } }),
    ).toBe("Ada");
    expect(
      actorLabel({ actorType: "admin", actorUserId: null, actorLabel: "Alphorn admin", actorUser: null }),
    ).toBe("Alphorn admin");
    expect(
      actorLabel({ actorType: "system", actorUserId: null, actorLabel: "Paddle", actorUser: null }),
    ).toBe("Paddle");
  });

  it("includes the admin panel actions", () => {
    expect(AUDIT_ACTIONS["subscription.override.update"]).toBeTruthy();
    expect(AUDIT_ACTIONS["subscription.plan.update"]).toBeTruthy();
  });
});
