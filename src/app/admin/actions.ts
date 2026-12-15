"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { runAction, UserError, type ActionResult } from "@/lib/action-result";
import { requireInstanceAdmin } from "@/lib/auth/server";
import * as admin from "@/lib/admin/mutations";
import { enforceRateLimit, RateLimitError } from "@/lib/rate-limit";
import { idSchema } from "@/lib/schemas";
import { isValidOverride, OVERRIDE_RULE } from "./override-rule";
import { endOfDayUtc, planExpiryError } from "./plan-expiry";

// Form fields arrive as strings: "" = plan default (null), -1 = unlimited, else a positive integer.
const overrideSchema = z
  .union([z.string(), z.number()])
  .refine(isValidOverride, OVERRIDE_RULE)
  .transform((v) => (v === "" ? null : Number(v)));

const overridesSchema = z.object({
  overrideMessageLimit: overrideSchema,
  overrideWebhookLimit: overrideSchema,
  overrideChannelLimit: overrideSchema,
  overrideRetentionDays: overrideSchema,
});

const planSchema = z.enum(["free", "pro", "business", "enterprise"]);

// expiresOn: "" = no end, else YYYY-MM-DD in the future (not for free).
const manualPlanSchema = z
  .object({ plan: planSchema, expiresOn: z.string().max(10) })
  .superRefine(({ plan, expiresOn }, ctx) => {
    const message = planExpiryError(plan, expiresOn);
    if (message) ctx.addIssue({ code: "custom", message, path: ["expiresOn"] });
  });

/** First step of every admin action: instance admin with 2FA, then at most 30 actions a minute. */
async function requireAdminId(): Promise<string> {
  const { session } = await requireInstanceAdmin();
  try {
    await enforceRateLimit(`admin:${session.user.id}`, 30, 60_000);
  } catch (err) {
    if (err instanceof RateLimitError) throw new UserError("Too many admin actions, try again in a minute");
    throw err;
  }
  return session.user.id;
}

export async function setLimitOverrides(
  orgId: string,
  overrides: z.input<typeof overridesSchema>,
): Promise<ActionResult> {
  return runAction(async () => {
    const adminId = await requireAdminId();
    const id = idSchema.parse(orgId);
    const data = overridesSchema.parse(overrides);
    await admin.setLimitOverrides(adminId, id, data);
    revalidatePath("/admin", "layout");
  });
}

export async function setManualPlan(orgId: string, plan: string, expiresOn = ""): Promise<ActionResult> {
  return runAction(async () => {
    const adminId = await requireAdminId();
    const id = idSchema.parse(orgId);
    const data = manualPlanSchema.parse({ plan, expiresOn });
    await admin.setManualPlan(adminId, id, data.plan, data.expiresOn ? endOfDayUtc(data.expiresOn) : null);
    revalidatePath("/admin", "layout");
  });
}

export async function resetSecondFactor(
  userId: string,
): Promise<ActionResult<{ passkeys: number; twoFactors: number; sessions: number }>> {
  return runAction(async () => {
    const adminId = await requireAdminId();
    const counts = await admin.resetUserSecondFactor(adminId, idSchema.parse(userId));
    revalidatePath("/admin", "layout");
    return counts;
  });
}

export async function signOutEverywhere(userId: string): Promise<ActionResult> {
  return runAction(async () => {
    const adminId = await requireAdminId();
    await admin.signOutEverywhere(adminId, idSchema.parse(userId));
    revalidatePath("/admin", "layout");
  });
}

export async function markEmailVerified(userId: string): Promise<ActionResult> {
  return runAction(async () => {
    const adminId = await requireAdminId();
    await admin.markEmailVerified(adminId, idSchema.parse(userId));
    revalidatePath("/admin", "layout");
  });
}

export async function lockUser(userId: string): Promise<ActionResult> {
  return runAction(async () => {
    const adminId = await requireAdminId();
    await admin.lockUser(adminId, idSchema.parse(userId));
    revalidatePath("/admin", "layout");
  });
}

export async function unlockUser(userId: string): Promise<ActionResult> {
  return runAction(async () => {
    const adminId = await requireAdminId();
    await admin.unlockUser(adminId, idSchema.parse(userId));
    revalidatePath("/admin", "layout");
  });
}
