"use server";

import { headers } from "next/headers";
import { auth } from "@/lib/auth";
import { requireSession } from "@/lib/auth/server";
import { APIError } from "better-auth/api";
import { idSchema } from "@/lib/schemas";
import { runAction, UserError, type ActionResult } from "@/lib/action-result";

export async function acceptInvitation(invitationId: string): Promise<ActionResult> {
  return runAction(async () => {
    await requireSession();

    let result;
    try {
      result = await auth.api.acceptInvitation({
        headers: await headers(),
        body: { invitationId: idSchema.parse(invitationId) },
      });
    } catch (err) {
      // e.g. the invitation expired or was sent to another email address
      if (err instanceof APIError && err.statusCode < 500 && err.message) throw new UserError(err.message);
      throw err;
    }

    const organizationId = result?.member?.organizationId;
    if (organizationId) {
      await auth.api.setActiveOrganization({
        headers: await headers(),
        body: { organizationId },
      });
    }
  });
}
