"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { updateWebhook, deleteWebhook } from "../../actions";
import { unwrap } from "@/lib/action-result";
import type { FilterDefinition, ChannelSelection } from "@/lib/filter/schema";
import { ChannelSelector } from "@/components/channel-selector";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import {
  MessageFormatFields,
  type MessageTemplates,
} from "@/components/message-format-fields";
import type { ExtractMode } from "@/lib/webhook-extract/mode";
import { ArrowLeft } from "lucide-react";
import { toast } from "sonner";
import { showError } from "@/lib/toast-error";
import type { ChannelOption } from "@/channels/types";

interface WebhookData {
  id: string;
  name: string;
  description: string | null;
  enabled: boolean;
  requireAuth: boolean;
  extractMode: string;
  extractSource: string | null;
  channels: { channelId: string; filter: unknown }[];
  titleTemplate: string | null;
  messageTemplate: string | null;
  tagsTemplate: string | null;
  priorityTemplate: string | null;
}

export default function EditWebhookForm({
  webhook,
  channels,
  availableTags,
}: {
  webhook: WebhookData;
  channels: ChannelOption[];
  availableTags: string[];
}) {
  const router = useRouter();

  const [name, setName] = useState(webhook.name);
  const [description, setDescription] = useState(webhook.description || "");
  const [enabled, setEnabled] = useState(webhook.enabled);
  const [requireAuth, setRequireAuth] = useState(webhook.requireAuth);
  const [selectedChannels, setSelectedChannels] = useState<ChannelSelection[]>(
    webhook.channels.map((wc) => ({
      channelId: wc.channelId,
      filter: (wc.filter as FilterDefinition | null) ?? null,
    }))
  );
  const [extractMode, setExtractMode] = useState<ExtractMode>(
    // Only written through the Zod-validated webhook actions.
    webhook.extractMode as ExtractMode
  );
  const [extractSource, setExtractSource] = useState(webhook.extractSource);
  const [templates, setTemplates] = useState<MessageTemplates>({
    titleTemplate: webhook.titleTemplate ?? "",
    messageTemplate: webhook.messageTemplate ?? "",
    tagsTemplate: webhook.tagsTemplate ?? "",
    priorityTemplate: webhook.priorityTemplate ?? "",
  });
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();

    // Loaded on submit: the schema pulls in zod + re2js.
    const { validateFilter } = await import("@/lib/filter/schema");
    for (const sel of selectedChannels) {
      const err = validateFilter(sel.filter);
      if (err) {
        showError(err, "Invalid filter");
        return;
      }
    }

    setSaving(true);
    try {
      unwrap(await updateWebhook(webhook.id, {
        name,
        description: description || undefined,
        enabled,
        requireAuth,
        channelIds: selectedChannels.map((s) => s.channelId),
        channelFilters: Object.fromEntries(
          selectedChannels.map((s) => [s.channelId, s.filter])
        ),
        extractMode,
        extractSource,
        titleTemplate: templates.titleTemplate || null,
        messageTemplate: templates.messageTemplate || null,
        tagsTemplate: templates.tagsTemplate || null,
        priorityTemplate: templates.priorityTemplate || null,
      }));
      toast.success("Webhook updated");
      router.push(`/webhooks/${webhook.id}`);
    } catch (err) {
      showError(err, "Failed to update");
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    setDeleting(true);
    try {
      unwrap(await deleteWebhook(webhook.id));
      toast.success("Webhook deleted");
      router.push("/webhooks");
    } catch (err) {
      showError(err, "Failed to delete");
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="max-w-2xl">
      <div className="flex items-center gap-4">
        <Button
          variant="ghost"
          size="icon"
          aria-label="Back to webhook"
          onClick={() => router.push(`/webhooks/${webhook.id}`)}
        >
          <ArrowLeft data-icon />
        </Button>
        <h1 className="text-2xl font-bold tracking-tight">Edit webhook</h1>
      </div>

      <form onSubmit={handleSave} className="mt-6 space-y-6">
        <div className="space-y-2">
          <Label htmlFor="webhook-name">Name</Label>
          <Input
            id="webhook-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            disabled={saving}
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor="webhook-desc">Description</Label>
          <Textarea
            id="webhook-desc"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            disabled={saving}
          />
        </div>

        <div className="flex items-center gap-3">
          <Switch
            checked={enabled}
            onCheckedChange={setEnabled}
            disabled={saving}
          />
          <Label>{enabled ? "Active" : "Disabled"}</Label>
        </div>

        <div className="flex items-center gap-3">
          <Switch
            checked={requireAuth}
            onCheckedChange={setRequireAuth}
            disabled={saving}
          />
          <Label>{requireAuth ? "API key required" : "No API key (URL is the secret)"}</Label>
        </div>

        <div className="space-y-2">
          <Label>Output channels</Label>
          <ChannelSelector
            channels={channels}
            selected={selectedChannels}
            onChange={setSelectedChannels}
            availableTags={availableTags}
          />
        </div>

        <div className="rounded-md border p-4">
          <MessageFormatFields
            mode={extractMode}
            source={extractSource}
            templates={templates}
            onChange={(mode, next) => {
              setExtractMode(mode);
              setTemplates(next);
            }}
            onSourceChange={setExtractSource}
            disabled={saving}
          />
        </div>

        <div className="flex gap-3">
          <Button type="submit" disabled={saving || deleting}>
            {saving ? "Saving..." : "Save changes"}
          </Button>
          <ConfirmDialog
            trigger={
              <Button
                type="button"
                variant="destructive"
                disabled={saving || deleting}
              >
                {deleting ? "Deleting..." : "Delete webhook"}
              </Button>
            }
            title="Delete webhook?"
            description="The endpoint stops accepting messages immediately. Messages already received stay in the message list. This action cannot be undone."
            confirmLabel="Delete webhook"
            onConfirm={handleDelete}
          />
        </div>
      </form>
    </div>
  );
}
