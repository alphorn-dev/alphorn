"use client";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxTrigger,
  ComboboxValue,
} from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { EXTRACT_MODES, type ExtractMode } from "@/lib/webhook-extract/mode";
import { SOURCE_OPTIONS } from "@/lib/webhook-extract/sources/meta";

export interface MessageTemplates {
  titleTemplate: string;
  messageTemplate: string;
  tagsTemplate: string;
  priorityTemplate: string;
}

export const EMPTY_TEMPLATES: MessageTemplates = {
  titleTemplate: "",
  messageTemplate: "",
  tagsTemplate: "",
  priorityTemplate: "",
};

const MODE_LABELS: Record<ExtractMode, string> = {
  auto: "Auto-detect",
  none: "None (generic)",
  template: "Custom template",
};

const MODE_HINTS: Record<ExtractMode, string> = {
  auto: "Recognizes common sources (e.g. GitHub, Sentry, Stripe) and formats each event type. Other payloads use the generic detection.",
  none: "Picks title and message from common fields (title, message, body, ...). Falls back to the raw JSON.",
  template: "Fields resolve {path.to.field} against the payload. Empty fields use the generic detection.",
};

// First entry is "no source chosen": its empty value is never stored.
const SOURCE_ITEMS = [
  { value: "", label: "Detect automatically" },
  ...SOURCE_OPTIONS.map((s) => ({ value: s.id as string, label: s.name })),
];

export function MessageFormatFields({
  mode,
  source,
  templates,
  onChange,
  onSourceChange,
  disabled,
}: {
  mode: ExtractMode;
  /** Sender chosen for "auto" mode, or null to detect it. */
  source: string | null;
  templates: MessageTemplates;
  onChange: (mode: ExtractMode, templates: MessageTemplates) => void;
  onSourceChange: (source: string | null) => void;
  disabled?: boolean;
}) {
  function setField(field: keyof MessageTemplates, fieldValue: string) {
    onChange(mode, { ...templates, [field]: fieldValue });
  }

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Label>Message format</Label>
        <Select
          value={mode}
          onValueChange={(v) => {
            if (v) onChange(v as ExtractMode, templates);
          }}
          disabled={disabled}
        >
          <SelectTrigger className="w-full max-w-xs">
            <SelectValue>{MODE_LABELS[mode]}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {EXTRACT_MODES.map((m) => (
              <SelectItem key={m} value={m}>
                {MODE_LABELS[m]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">
          {MODE_HINTS[mode]}
        </p>
      </div>

      {mode === "auto" && (
        <div className="space-y-2">
          <Label>Source</Label>
          <Combobox
            items={SOURCE_ITEMS}
            value={SOURCE_ITEMS.find((item) => item.value === (source ?? "")) ?? SOURCE_ITEMS[0]}
            onValueChange={(item) => {
              if (item) onSourceChange(item.value || null);
            }}
            disabled={disabled}
          >
            <ComboboxTrigger className="w-full max-w-xs" aria-label="Source">
              <ComboboxValue />
            </ComboboxTrigger>
            <ComboboxContent>
              <ComboboxInput placeholder="Search sources" aria-label="Search sources" />
              <ComboboxEmpty>No source found.</ComboboxEmpty>
              <ComboboxList>
                {(item: (typeof SOURCE_ITEMS)[number]) => (
                  <ComboboxItem key={item.value} value={item}>
                    {item.label}
                  </ComboboxItem>
                )}
              </ComboboxList>
            </ComboboxContent>
          </Combobox>
          <p className="text-xs text-muted-foreground">
            Choose the sender if detection picks the wrong one. Payloads that are not from it use the generic detection.
          </p>
        </div>
      )}

      {mode === "template" && (
        <>
          <div className="space-y-2">
            <Label htmlFor="title-tpl">Title template</Label>
            <Input
              id="title-tpl"
              value={templates.titleTemplate}
              onChange={(e) => setField("titleTemplate", e.target.value)}
              placeholder="{action}: {issue.title}"
              disabled={disabled}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="message-tpl">Message template</Label>
            <Textarea
              id="message-tpl"
              value={templates.messageTemplate}
              onChange={(e) => setField("messageTemplate", e.target.value)}
              placeholder="{issue.body}"
              disabled={disabled}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="tags-tpl">Tags template (comma-separated)</Label>
            <Input
              id="tags-tpl"
              value={templates.tagsTemplate}
              onChange={(e) => setField("tagsTemplate", e.target.value)}
              placeholder="github,{repository.name}"
              disabled={disabled}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="priority-tpl">Priority template (number)</Label>
            <Input
              id="priority-tpl"
              value={templates.priorityTemplate}
              onChange={(e) => setField("priorityTemplate", e.target.value)}
              placeholder="{severity}"
              disabled={disabled}
            />
          </div>
        </>
      )}
    </div>
  );
}
