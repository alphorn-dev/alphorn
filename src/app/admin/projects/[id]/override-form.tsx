"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { unwrap } from "@/lib/action-result";
import { showError } from "@/lib/toast-error";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { setLimitOverrides } from "../../actions";
import { isValidOverride, OVERRIDE_RULE } from "../../override-rule";

const FIELDS = [
  { key: "overrideMessageLimit", label: "Messages per period" },
  { key: "overrideWebhookLimit", label: "Webhooks" },
  { key: "overrideChannelLimit", label: "Channels" },
  { key: "overrideRetentionDays", label: "Retention (days)" },
] as const;

type Key = (typeof FIELDS)[number]["key"];

export function OverrideForm({
  orgId,
  initial,
  defaults,
}: {
  orgId: string;
  initial: Record<Key, number | null>;
  /** The plan's own limit per field (null = unlimited), shown as the placeholder. */
  defaults: Record<Key, number | null>;
}) {
  const router = useRouter();
  const [values, setValues] = useState<Record<Key, string>>(
    () => Object.fromEntries(FIELDS.map((f) => [f.key, initial[f.key]?.toString() ?? ""])) as Record<Key, string>,
  );
  const [saving, setSaving] = useState(false);
  const [invalid, setInvalid] = useState<Key[]>([]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const wrong = FIELDS.map((f) => f.key).filter((k) => !isValidOverride(values[k]));
    setInvalid(wrong);
    if (wrong.length > 0) return;
    setSaving(true);
    try {
      unwrap(await setLimitOverrides(orgId, values));
      toast.success("Overrides saved");
      router.refresh();
    } catch (err) {
      showError(err, "Failed to save overrides");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        {FIELDS.map((f) => (
          <div key={f.key} className="space-y-1.5">
            <Label htmlFor={f.key}>{f.label}</Label>
            <Input
              id={f.key}
              inputMode="numeric"
              placeholder={`Plan default (${defaults[f.key]?.toLocaleString("en-US") ?? "unlimited"})`}
              value={values[f.key]}
              aria-invalid={invalid.includes(f.key) || undefined}
              aria-describedby={invalid.includes(f.key) ? `${f.key}-error` : undefined}
              onChange={(e) => {
                setValues({ ...values, [f.key]: e.target.value });
                setInvalid(invalid.filter((k) => k !== f.key));
              }}
            />
            {invalid.includes(f.key) && (
              <p id={`${f.key}-error`} className="text-sm text-destructive" role="alert">
                {OVERRIDE_RULE}
              </p>
            )}
          </div>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">Empty = plan default, -1 = unlimited, otherwise a positive whole number.</p>
      <Button type="submit" disabled={saving} className="cursor-pointer">
        {saving ? "Saving..." : "Save overrides"}
      </Button>
    </form>
  );
}
