"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { getChannelMeta } from "@/channels/meta";
import {
  updateChannel,
  deleteChannel,
  testChannel,
  getSseConnectionCount,
  regenerateChannelPublicId,
} from "../../actions";
import { ChannelConfigForm, SetupGuidePanel } from "@/components/channel-config-form";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { ArrowLeft, RefreshCw } from "lucide-react";
import { CopyButton } from "@/components/copy-button";
import { toast } from "sonner";
import { showError } from "@/lib/toast-error";
import { unwrap } from "@/lib/action-result";
import { WebhookHostHint, webhookConflict as isWebhookConflict } from "@/components/webhook-host-hint";

interface ChannelData {
  id: string;
  name: string;
  type: string;
  config: Record<string, unknown>;
  enabled: boolean;
  publicId: string;
}

export default function EditChannelForm({
  initialChannel,
  appUrl,
}: {
  initialChannel: ChannelData;
  appUrl: string;
}) {
  const router = useRouter();

  const [name, setName] = useState(initialChannel.name);
  const [config, setConfig] = useState<Record<string, unknown>>(
    initialChannel.config || {}
  );
  const [enabled, setEnabled] = useState(initialChannel.enabled);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [connections, setConnections] = useState<Awaited<ReturnType<typeof getSseConnectionCount>>>(null);
  const [publicId, setPublicId] = useState(initialChannel.publicId);
  const origin = useSyncExternalStore(
    () => () => {},
    () => window.location.origin,
    () => "",
  );

  useEffect(() => {
    if (initialChannel.type !== "sse") return;
    const poll = () => getSseConnectionCount(initialChannel.id).then(setConnections).catch(() => {});
    poll();
    const interval = setInterval(poll, 5000);
    return () => clearInterval(interval);
  }, [initialChannel.id, initialChannel.type]);

  const handler = getChannelMeta(initialChannel.type);

  const webhookConflict =
    initialChannel.type === "webhook" &&
    typeof config.url === "string" &&
    isWebhookConflict(config.url, appUrl);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      unwrap(await updateChannel(initialChannel.id, { name, config, enabled }));
      toast.success("Channel updated");
      // Stay here so the saved config can be checked with "Send test message".
      router.refresh();
    } catch (err) {
      showError(err, "Failed to update");
    } finally {
      setSaving(false);
    }
  }

  async function handleTest() {
    setTesting(true);
    try {
      unwrap(await testChannel(initialChannel.id));
      toast.success("Test message sent successfully");
    } catch (err) {
      showError(err, "Test failed");
    } finally {
      setTesting(false);
    }
  }

  async function handleDelete() {
    setDeleting(true);
    try {
      unwrap(await deleteChannel(initialChannel.id));
      toast.success("Channel deleted");
      router.push("/channels");
    } catch (err) {
      showError(err, "Failed to delete");
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div>
      <div className="flex items-center gap-4">
        <Button
          variant="ghost"
          size="icon"
          aria-label="Back to channel"
          onClick={() => router.push(`/channels/${initialChannel.id}`)}
        >
          <ArrowLeft data-icon />
        </Button>
        <h1 className="text-2xl font-bold tracking-tight">
          Edit {handler?.displayName || initialChannel.type}
        </h1>
      </div>

      <div className="mt-6 flex flex-col lg:flex-row gap-6">
        {/* Config form - left side */}
        <form onSubmit={handleSave} className="flex-1 min-w-0 space-y-6">
          <div className="space-y-2">
            <Label htmlFor="channel-name">Channel name</Label>
            <Input
              id="channel-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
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

          {initialChannel.type === "sse" && connections !== null && (
            <div className="flex items-center gap-2">
              <span className={`inline-block size-2 rounded-full ${connections.count > 0 ? "bg-success" : "bg-muted-foreground/40"}`} />
              <span className="text-sm text-muted-foreground">
                {connections.count === 0
                  ? "No active connections"
                  : `${connections.count} active connection${connections.count !== 1 ? "s" : ""}`}
                {connections.thisInstanceOnly && " on this server"}
              </span>
            </div>
          )}

          {initialChannel.type === "sse" && origin && (
            <div className="space-y-2">
              <Label>Stream URL</Label>
              <div className="flex items-center gap-2">
                <code className="flex-1 rounded-md border bg-muted px-3 py-2 text-sm font-mono break-all">
                  {`${origin}/api/stream/${publicId}`}
                </code>
                <CopyButton
                  value={`${origin}/api/stream/${publicId}`}
                  label="Copy stream URL"
                  toastMessage="Stream URL copied"
                />
                <ConfirmDialog
                  trigger={
                    <Button type="button" variant="outline" size="icon" aria-label="Regenerate stream URL">
                      <RefreshCw data-icon />
                    </Button>
                  }
                  title="Regenerate stream URL?"
                  description="The current URL stops working immediately: open streams receive no further messages and new connections are refused. Update every client with the new URL."
                  confirmLabel="Regenerate URL"
                  onConfirm={async () => {
                    try {
                      setPublicId(unwrap(await regenerateChannelPublicId(initialChannel.id)));
                      setConnections((c) => c && { ...c, count: 0 });
                      toast.success("Stream URL regenerated");
                    } catch (err) {
                      showError(err, "Failed to regenerate stream URL");
                    }
                  }}
                />
              </div>
              <p className="text-xs text-muted-foreground">
                Use this URL with EventSource in a browser or{" "}
                <code className="rounded bg-muted px-1 text-xs">curl -N</code>
              </p>
            </div>
          )}

          {initialChannel.type === "webhook" && (
            <WebhookHostHint
              url={(config.url as string) || ""}
              appUrl={appUrl}
            />
          )}

          {handler && (
            <ChannelConfigForm
              fields={handler.configFields}
              values={config}
              onChange={setConfig}
            />
          )}

          <div className="flex gap-3 flex-wrap">
            <Button type="submit" disabled={saving || deleting || webhookConflict}>
              {saving ? "Saving..." : "Save changes"}
            </Button>
            {handler?.hasTest && (
              <Button
                type="button"
                variant="outline"
                disabled={testing || saving || webhookConflict}
                onClick={handleTest}
              >
                {testing ? "Sending test..." : "Send test message"}
              </Button>
            )}
            <ConfirmDialog
              trigger={
                <Button
                  type="button"
                  variant="destructive"
                  disabled={saving || deleting}
                >
                  {deleting ? "Deleting..." : "Delete"}
                </Button>
              }
              title="Delete channel?"
              description="This will permanently delete this channel. Webhooks linked to it will no longer deliver to this channel."
              confirmLabel="Delete channel"
              onConfirm={handleDelete}
            />
          </div>
        </form>

        {/* Setup guide - right side on large screens, below on small */}
        {handler?.setupGuide && (
          <div className="lg:w-[400px] lg:shrink-0">
            <div className="lg:sticky lg:top-6">
              <SetupGuidePanel guide={handler.setupGuide} />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
