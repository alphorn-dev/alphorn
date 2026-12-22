"use server";

import { isDeepStrictEqual } from "node:util";
import { prisma } from "@/lib/db";
import { requireSession, requireOrgSession, requireAdminOrOwner } from "@/lib/auth/server";
import { recordAudit } from "@/lib/audit";
import { getOrgLimits } from "@/lib/billing/subscription";
import { withinWebhookLimit } from "@/lib/webhook-limit";
import { GITHUB_EVENT_IDS } from "@/lib/github/events";
import {
  generateApiKey,
  generatePublicId,
  generateWebhookId,
  hashApiKey,
  apiKeyPrefix,
} from "@/lib/api-key";
import { revalidatePath } from "next/cache";
import { FilterDefinition as FilterDefinitionSchema } from "@/lib/filter/schema";
import type { FilterDefinition } from "@/lib/filter/schema";
import { z } from "zod";
import { descriptionSchema, idSchema, resourceNameSchema } from "@/lib/schemas";
import { EXTRACT_MODES, type ExtractMode } from "@/lib/webhook-extract/mode";
import { SOURCE_IDS } from "@/lib/webhook-extract/sources/meta";
import { runAction, UserError, type ActionResult } from "@/lib/action-result";

const templateStringSchema = z
  .string()
  .max(500, "Template must be 500 characters or fewer")
  .nullable()
  .optional();

const webhookTemplatesSchema = z.object({
  extractMode: z.enum(EXTRACT_MODES),
  extractSource: z.enum(SOURCE_IDS).nullable(),
  titleTemplate: templateStringSchema,
  messageTemplate: templateStringSchema,
  tagsTemplate: templateStringSchema,
  priorityTemplate: templateStringSchema,
});

// Filters are stored as parsed, so unknown keys never reach the DB.
const channelLinksSchema = z.object({
  channelIds: z.array(idSchema).max(200, "Too many channels"),
  channelFilters: z.record(idSchema, FilterDefinitionSchema.nullable()).optional(),
});

// A chosen source only means something in "auto" mode.
const sourceFor = (mode: ExtractMode, source: string | null | undefined) =>
  mode === "auto" ? (source ?? null) : null;

const webhookMetaSchema = z.object({ name: resourceNameSchema, description: descriptionSchema });

const webhookInputSchema = webhookMetaSchema.extend(channelLinksSchema.shape).extend({
  requireAuth: z.boolean().optional(),
  extractMode: z.enum(EXTRACT_MODES).optional(),
  extractSource: z.string().nullable().optional(),
  titleTemplate: templateStringSchema,
  messageTemplate: templateStringSchema,
  tagsTemplate: templateStringSchema,
  priorityTemplate: templateStringSchema,
});

const webhookUpdateSchema = webhookInputSchema.extend({
  enabled: z.boolean(),
  requireAuth: z.boolean(),
  extractMode: z.enum(EXTRACT_MODES),
});

/** What saving these channel links would change, against the stored ones. */
function linkChanges(
  links: { channelId: string; filter: unknown }[],
  channelIds: string[],
  filters: Record<string, FilterDefinition | null | undefined>,
) {
  const stored = new Map(links.map((l) => [l.channelId, l.filter]));
  return {
    channels: stored.size !== new Set(channelIds).size || !channelIds.every((id) => stored.has(id)),
    // JSON round trip: the stored filter has no undefined-valued keys.
    filters: channelIds.some(
      (id) => !isDeepStrictEqual(stored.get(id) ?? null, JSON.parse(JSON.stringify(filters[id] ?? null))),
    ),
  };
}

async function assertChannelsBelongToOrg(channelIds: string[], orgId: string) {
  if (channelIds.length === 0) return;
  const unique = Array.from(new Set(channelIds));
  const count = await prisma.channel.count({
    where: { id: { in: unique }, organizationId: orgId, deletedAt: null },
  });
  if (count !== unique.length) {
    throw new UserError("One or more channels do not belong to this project");
  }
}

export async function getWebhooksForOrg() {
  const session = await requireSession();
  const orgId = session.session.activeOrganizationId;
  if (!orgId) return [];

  // Never ship key material (apiKeyHash) or channel configs (credentials) to
  // the list view - it only renders names, counts, and status.
  const webhooks = await prisma.webhook.findMany({
    where: { organizationId: orgId, deletedAt: null },
    select: {
      id: true,
      name: true,
      enabled: true,
      createdAt: true,
      // The endpoint URL is already shown to every member on the detail page.
      publicId: true,
      githubInstallation: { select: { installationId: true } },
      channels: {
        select: {
          channelId: true,
          channel: { select: { name: true } },
        },
      },
    },
    orderBy: { createdAt: "desc" },
  });
  // Not a relation _count in the query above: Prisma turns that into a GROUP BY over the
  // whole Message table, every project included.
  const counts = await prisma.message.groupBy({
    by: ["webhookId"],
    where: { webhookId: { in: webhooks.map((w) => w.id) } },
    _count: { _all: true },
  });
  const messagesByWebhook = new Map(counts.map((c) => [c.webhookId, c._count._all]));
  return webhooks.map((w) => ({ ...w, _count: { messages: messagesByWebhook.get(w.id) ?? 0 } }));
}

export async function getWebhookById(rawId: string) {
  const { orgId } = await requireOrgSession();
  const parsedId = idSchema.safeParse(rawId);
  if (!parsedId.success) return null;
  const id = parsedId.data;

  // apiKeyPrefix is safe to display; apiKeyHash and channel configs are not
  // shipped to the client (the detail page is visible to any org member).
  const webhook = await prisma.webhook.findFirst({
    where: { id, organizationId: orgId, deletedAt: null },
    select: {
      id: true,
      name: true,
      description: true,
      enabled: true,
      requireAuth: true,
      apiKeyPrefix: true,
      publicId: true,
      extractMode: true,
      extractSource: true,
      titleTemplate: true,
      messageTemplate: true,
      tagsTemplate: true,
      priorityTemplate: true,
      channels: {
        select: {
          channelId: true,
          enabled: true,
          filter: true,
          channel: { select: { id: true, name: true, type: true } },
        },
      },
      githubInstallation: {
        select: { installationId: true, events: true, suspendedAt: true },
      },
    },
  });
  // A source that a later version removed: back to detection, as the receiver treats it.
  // Otherwise the edit form would send the stale id back and every save would be rejected.
  return (
    webhook && {
      ...webhook,
      extractSource: (SOURCE_IDS as readonly (string | null)[]).includes(webhook.extractSource) ? webhook.extractSource : null,
    }
  );
}

export async function createWebhook(data: {
  name: string;
  description?: string;
  requireAuth?: boolean;
  channelIds: string[];
  channelFilters?: Record<string, FilterDefinition | null>;
  extractMode?: ExtractMode;
  extractSource?: string | null;
  titleTemplate?: string | null;
  messageTemplate?: string | null;
  tagsTemplate?: string | null;
  priorityTemplate?: string | null;
}): Promise<ActionResult<{ id: string; apiKey: string; publicId: string }>> {
  return runAction(async () => {
    const { session, orgId } = await requireAdminOrOwner();
    const input = webhookInputSchema.parse(data);
    const filters = input.channelFilters ?? {};
    await assertChannelsBelongToOrg(input.channelIds, orgId);

    const templates = webhookTemplatesSchema.parse({
      extractMode: input.extractMode ?? "auto",
      extractSource: sourceFor(input.extractMode ?? "auto", input.extractSource),
      titleTemplate: input.titleTemplate ?? null,
      messageTemplate: input.messageTemplate ?? null,
      tagsTemplate: input.tagsTemplate ?? null,
      priorityTemplate: input.priorityTemplate ?? null,
    });

    const apiKey = generateApiKey();
    const webhook = await withinWebhookLimit(orgId, (tx) =>
      tx.webhook.create({
        data: {
          id: generateWebhookId(),
          name: input.name,
          description: input.description || null,
          apiKeyHash: hashApiKey(apiKey),
          apiKeyPrefix: apiKeyPrefix(apiKey),
          publicId: generatePublicId(),
          requireAuth: input.requireAuth ?? false,
          organizationId: orgId,
          extractMode: templates.extractMode,
          extractSource: templates.extractSource,
          titleTemplate: templates.titleTemplate ?? null,
          messageTemplate: templates.messageTemplate ?? null,
          tagsTemplate: templates.tagsTemplate ?? null,
          priorityTemplate: templates.priorityTemplate ?? null,
          channels: {
            create: input.channelIds.map((channelId) => ({
              channelId,
              filter: filters[channelId] ?? undefined,
            })),
          },
        },
      }),
    );

    await recordAudit({
      orgId,
      actor: { type: "user", userId: session.user.id },
      action: "webhook.create",
      target: { type: "webhook", id: webhook.id, name: webhook.name },
    });
    revalidatePath("/webhooks");
    // Return the plaintext key once - it is never recoverable from the DB after
    // this. The caller shows it to the user and discards it.
    return { id: webhook.id, apiKey, publicId: webhook.publicId };
  });
}

export async function updateWebhook(
  id: string,
  data: {
    name: string;
    description?: string;
    enabled: boolean;
    requireAuth: boolean;
    channelIds: string[];
    channelFilters?: Record<string, FilterDefinition | null>;
    extractMode: ExtractMode;
    extractSource?: string | null;
    titleTemplate?: string | null;
    messageTemplate?: string | null;
    tagsTemplate?: string | null;
    priorityTemplate?: string | null;
  }
): Promise<ActionResult> {
  return runAction(async () => {
    const { session, orgId } = await requireAdminOrOwner();
    const webhookId = idSchema.parse(id);
    const input = webhookUpdateSchema.parse(data);

    const existing = await prisma.webhook.findFirst({
      where: { id: webhookId, organizationId: orgId, deletedAt: null },
    });
    if (!existing) throw new UserError("Webhook not found");

    // Re-enabling must respect the plan limit enforcePlanLimits applies on
    // downgrade (counted over enabled rows, unlike creation).
    if (input.enabled && !existing.enabled) {
      const limits = await getOrgLimits(orgId);
      if (limits?.webhooks !== null && limits?.webhooks !== undefined) {
        const enabledCount = await prisma.webhook.count({
          where: { organizationId: orgId, enabled: true, deletedAt: null },
        });
        if (enabledCount >= limits.webhooks) {
          throw new UserError(
            `Webhook limit reached (${limits.webhooks} enabled). Upgrade your plan or disable another webhook.`,
          );
        }
      }
    }

    const filters = input.channelFilters ?? {};
    await assertChannelsBelongToOrg(input.channelIds, orgId);

    const templates = webhookTemplatesSchema.parse({
      extractMode: input.extractMode,
      extractSource: sourceFor(input.extractMode, input.extractSource),
      titleTemplate: input.titleTemplate ?? null,
      messageTemplate: input.messageTemplate ?? null,
      tagsTemplate: input.tagsTemplate ?? null,
      priorityTemplate: input.priorityTemplate ?? null,
    });

    // Recreating the links would reset `enabled` to its default and silently
    // un-mute channels toggled off via toggleWebhookChannel - carry it over.
    const links = await prisma.webhookChannel.findMany({
      where: { webhookId: existing.id },
      select: { channelId: true, enabled: true, filter: true },
    });
    const enabledByChannel = new Map(links.map((l) => [l.channelId, l.enabled]));
    const linkChange = linkChanges(links, input.channelIds, filters);

    await prisma.$transaction([
      prisma.webhookChannel.deleteMany({
        where: { webhookId: existing.id, webhook: { organizationId: orgId } },
      }),
      prisma.webhook.update({
        where: { id: existing.id },
        data: {
          name: input.name,
          description: input.description || null,
          enabled: input.enabled,
          requireAuth: input.requireAuth,
          extractMode: templates.extractMode,
          extractSource: templates.extractSource,
          titleTemplate: templates.titleTemplate ?? null,
          messageTemplate: templates.messageTemplate ?? null,
          tagsTemplate: templates.tagsTemplate ?? null,
          priorityTemplate: templates.priorityTemplate ?? null,
          channels: {
            create: input.channelIds.map((channelId) => ({
              channelId,
              filter: filters[channelId] ?? undefined,
              enabled: enabledByChannel.get(channelId) ?? true,
            })),
          },
        },
      }),
    ]);

    // Field names only: template texts and filters are not stored in the log.
    const changed = [
      input.name !== existing.name && "name",
      (input.description || null) !== existing.description && "description",
      input.enabled !== existing.enabled && "enabled",
      input.requireAuth !== existing.requireAuth && "requireAuth",
      templates.extractMode !== existing.extractMode && "extractMode",
      templates.extractSource !== existing.extractSource && "extractSource",
      (templates.titleTemplate ?? null) !== existing.titleTemplate && "titleTemplate",
      (templates.messageTemplate ?? null) !== existing.messageTemplate && "messageTemplate",
      (templates.tagsTemplate ?? null) !== existing.tagsTemplate && "tagsTemplate",
      (templates.priorityTemplate ?? null) !== existing.priorityTemplate && "priorityTemplate",
      linkChange.channels && "channels",
      linkChange.filters && "filters",
    ].filter((f) => f !== false);
    if (changed.length > 0) {
      await recordAudit({
        orgId,
        actor: { type: "user", userId: session.user.id },
        action: "webhook.update",
        target: { type: "webhook", id: existing.id, name: input.name },
        metadata: { changed },
      });
    }
    revalidatePath("/webhooks");
  });
}

export async function deleteWebhook(id: string): Promise<ActionResult> {
  return runAction(async () => {
    const { session, orgId } = await requireAdminOrOwner();
    const webhookId = idSchema.parse(id);

    const existing = await prisma.webhook.findFirst({
      where: { id: webhookId, organizationId: orgId, deletedAt: null },
    });
    if (!existing) throw new UserError("Webhook not found");

    // Soft-delete: tombstone the row so Messages/Deliveries retain history.
    // The Webhook UPDATE trigger flushes the receiver cache (/n/:publicId -> 404).
    // A GitHub connection is unlinked too, so the installation can be
    // connected to this project again (one link per installation and project).
    await prisma.$transaction([
      prisma.githubInstallation.deleteMany({
        where: { webhookId: existing.id, organizationId: orgId },
      }),
      prisma.webhook.update({
        where: { id: existing.id },
        data: { deletedAt: new Date(), enabled: false },
      }),
    ]);
    await recordAudit({
      orgId,
      actor: { type: "user", userId: session.user.id },
      action: "webhook.delete",
      target: { type: "webhook", id: existing.id, name: existing.name },
    });
    revalidatePath("/webhooks");
  });
}

export async function regenerateApiKey(id: string): Promise<ActionResult<string>> {
  return runAction(async () => {
    const { session, orgId } = await requireAdminOrOwner();
    const webhookId = idSchema.parse(id);

    const existing = await prisma.webhook.findFirst({
      where: { id: webhookId, organizationId: orgId, deletedAt: null },
    });
    if (!existing) throw new UserError("Webhook not found");

    const apiKey = generateApiKey();
    await prisma.webhook.update({
      where: { id: existing.id },
      data: { apiKeyHash: hashApiKey(apiKey), apiKeyPrefix: apiKeyPrefix(apiKey) },
    });

    await recordAudit({
      orgId,
      actor: { type: "user", userId: session.user.id },
      action: "webhook.api_key.regenerate",
      target: { type: "webhook", id: existing.id, name: existing.name },
    });
    revalidatePath("/webhooks");
    // Plaintext returned once; only the hash is persisted.
    return apiKey;
  });
}

export async function updateWebhookRequireAuth(
  id: string,
  requireAuth: boolean,
): Promise<ActionResult> {
  return runAction(async () => {
    const { session, orgId } = await requireAdminOrOwner();
    const webhookId = idSchema.parse(id);
    const required = z.boolean().parse(requireAuth);

    const existing = await prisma.webhook.findFirst({
      where: { id: webhookId, organizationId: orgId, deletedAt: null },
    });
    if (!existing) throw new UserError("Webhook not found");
    if (existing.requireAuth === required) return;

    await prisma.webhook.update({
      where: { id: existing.id },
      data: { requireAuth: required },
    });

    await recordAudit({
      orgId,
      actor: { type: "user", userId: session.user.id },
      action: "webhook.require_auth.update",
      target: { type: "webhook", id: existing.id, name: existing.name },
      metadata: { enabled: required },
      severity: required ? "medium" : "high",
      pulseward: { action: required ? "webhook.require_auth.enable" : "webhook.require_auth.disable" },
    });
    revalidatePath("/webhooks");
  });
}

export async function updateWebhookChannels(
  webhookId: string,
  data: {
    channelIds: string[];
    channelFilters?: Record<string, FilterDefinition | null>;
  }
): Promise<ActionResult> {
  return runAction(async () => {
    const { session, orgId } = await requireAdminOrOwner();
    const id = idSchema.parse(webhookId);
    const input = channelLinksSchema.parse(data);

    const existing = await prisma.webhook.findFirst({
      where: { id, organizationId: orgId, deletedAt: null },
    });
    if (!existing) throw new UserError("Webhook not found");

    const filters = input.channelFilters ?? {};
    await assertChannelsBelongToOrg(input.channelIds, orgId);

    // Recreating the links would reset `enabled` to its default: carry it over.
    const links = await prisma.webhookChannel.findMany({
      where: { webhookId: existing.id },
      select: { channelId: true, enabled: true, filter: true },
    });
    const change = linkChanges(links, input.channelIds, filters);
    if (!change.channels && !change.filters) return;
    const enabledByChannel = new Map(links.map((l) => [l.channelId, l.enabled]));

    await prisma.$transaction([
      prisma.webhookChannel.deleteMany({
        where: { webhookId: existing.id, webhook: { organizationId: orgId } },
      }),
      ...input.channelIds.map((channelId) =>
        prisma.webhookChannel.create({
          data: {
            webhookId: existing.id,
            channelId,
            filter: filters[channelId] ?? undefined,
            enabled: enabledByChannel.get(channelId) ?? true,
          },
        })
      ),
    ]);

    await recordAudit({
      orgId,
      actor: { type: "user", userId: session.user.id },
      action: "webhook.channels.update",
      target: { type: "webhook", id: existing.id, name: existing.name },
      metadata: { channels: input.channelIds.length },
    });
    revalidatePath("/webhooks");
  });
}

export async function toggleWebhookChannel(
  webhookId: string,
  channelId: string,
  enabled: boolean
): Promise<ActionResult> {
  return runAction(async () => {
    const { session, orgId } = await requireAdminOrOwner();
    const id = idSchema.parse(webhookId);
    const linkChannelId = idSchema.parse(channelId);
    const linkEnabled = z.boolean().parse(enabled);

    const existing = await prisma.webhook.findFirst({
      where: { id, organizationId: orgId, deletedAt: null },
    });
    if (!existing) throw new UserError("Webhook not found");

    const where = { webhookId_channelId: { webhookId: existing.id, channelId: linkChannelId } };
    const link = await prisma.webhookChannel.findUniqueOrThrow({ where, select: { enabled: true } });
    if (link.enabled === linkEnabled) return;
    await prisma.webhookChannel.update({ where, data: { enabled: linkEnabled } });

    await recordAudit({
      orgId,
      actor: { type: "user", userId: session.user.id },
      action: "webhook.channel.toggle",
      target: { type: "webhook", id: existing.id, name: existing.name },
      metadata: { channelId: linkChannelId, enabled: linkEnabled },
    });
    revalidatePath("/webhooks");
  });
}

export async function regeneratePublicId(id: string): Promise<ActionResult<string>> {
  return runAction(async () => {
    const { session, orgId } = await requireAdminOrOwner();
    const webhookId = idSchema.parse(id);

    const existing = await prisma.webhook.findFirst({
      where: { id: webhookId, organizationId: orgId, deletedAt: null },
    });
    if (!existing) throw new UserError("Webhook not found");

    const webhook = await prisma.webhook.update({
      where: { id: existing.id },
      data: { publicId: generatePublicId() },
    });

    await recordAudit({
      orgId,
      actor: { type: "user", userId: session.user.id },
      action: "webhook.public_id.regenerate",
      target: { type: "webhook", id: existing.id, name: existing.name },
    });
    revalidatePath("/webhooks");
    return webhook.publicId;
  });
}

export async function updateGithubEvents(
  webhookId: string,
  events: string[],
): Promise<ActionResult> {
  return runAction(async () => {
    const { session, orgId } = await requireAdminOrOwner();
    const id = idSchema.parse(webhookId);
    const parsed = z.array(z.enum(GITHUB_EVENT_IDS)).max(GITHUB_EVENT_IDS.length).parse(events);

    const where = { webhookId: id, organizationId: orgId };
    const link = await prisma.githubInstallation.findFirst({ where, select: { events: true } });
    if (!link) throw new UserError("GitHub connection not found");
    const selected = Array.from(new Set(parsed));
    if (isDeepStrictEqual([...link.events].sort(), [...selected].sort())) return;
    await prisma.githubInstallation.updateMany({ where, data: { events: selected } });

    await recordAudit({
      orgId,
      actor: { type: "user", userId: session.user.id },
      action: "webhook.github_events.update",
      target: { type: "webhook", id },
      metadata: { events: selected },
    });
    revalidatePath(`/webhooks/${id}`);
  });
}
