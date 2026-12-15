"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { unwrap } from "@/lib/action-result";
import { showError } from "@/lib/toast-error";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { setManualPlan } from "../../actions";
import { planExpiryError } from "../../plan-expiry";

const PLANS = ["free", "pro", "business", "enterprise"];

/** `expiresOn`: the current end date as YYYY-MM-DD (UTC), "" for none. */
export function PlanForm({ orgId, plan, expiresOn }: { orgId: string; plan: string; expiresOn: string }) {
  const router = useRouter();
  const [value, setValue] = useState(plan);
  const [date, setDate] = useState(expiresOn);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const wrong = planExpiryError(value, date);
    setError(wrong);
    if (wrong) return;
    setSaving(true);
    try {
      unwrap(await setManualPlan(orgId, value, date));
      toast.success("Plan updated");
      router.refresh();
    } catch (err) {
      showError(err, "Failed to update plan");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-wrap items-end gap-2">
      <div className="space-y-1.5">
        <Label htmlFor="plan">Plan</Label>
        <Select
          value={value}
          onValueChange={(v) => {
            if (!v) return;
            setValue(v);
            // The free plan has no end date (planExpiryError).
            if (v === "free") setDate("");
            setError(null);
          }}
        >
          <SelectTrigger id="plan" className="w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {PLANS.map((p) => (
              <SelectItem key={p} value={p}>
                {p}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="plan-ends">Ends after (UTC, optional)</Label>
        <Input
          id="plan-ends"
          type="date"
          className="w-44"
          value={date}
          // Today in UTC is the earliest end planExpiryError accepts (the plan ends at 23:59:59 UTC).
          min={new Date().toISOString().slice(0, 10)}
          disabled={value === "free"}
          suppressHydrationWarning
          aria-invalid={!!error || undefined}
          aria-describedby={error ? "plan-ends-error" : undefined}
          onChange={(e) => {
            setDate(e.target.value);
            setError(null);
          }}
        />
      </div>
      <Button type="submit" disabled={saving || (value === plan && date === expiresOn)} className="cursor-pointer">
        {saving ? "Saving..." : "Set plan"}
      </Button>
      {error && (
        <p id="plan-ends-error" className="w-full text-sm text-destructive" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}
