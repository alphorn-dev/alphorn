"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { requireAdminOrOwner } from "@/lib/auth/server";
import { githubAppConfig } from "@/lib/github/app";
import { beginConnect } from "@/lib/github/connect";

const installationIdSchema = z.string().regex(/^\d{1,19}$/).nullable();

/**
 * Starts the GitHub connect flow (OAuth) for an installation, or with null for the picker. A POST
 * from our own page, so another site can't start it; the callback then verifies the id.
 */
export async function startGithubConnect(installationId: string | null): Promise<void> {
  const { orgId } = await requireAdminOrOwner();
  const config = githubAppConfig();
  const parsed = installationIdSchema.safeParse(installationId);
  if (!config || !parsed.success) redirect("/webhooks?github_error=install");

  const { url, cookie } = beginConnect(config, parsed.data, orgId);
  (await cookies()).set(cookie);
  redirect(url);
}
