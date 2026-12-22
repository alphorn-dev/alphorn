"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { DataTable, dataTableColumns } from "@/components/data-table";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { AUDIT_ACTIONS, actorLabel, type AuditAction } from "@/lib/audit-catalog";
import { LocalTime } from "@/components/relative-time";
import { showError } from "@/lib/toast-error";
import { getAuditLogPage } from "./audit-actions";
import { getMembers } from "./members-actions";

type Page = Awaited<ReturnType<typeof getAuditLogPage>>;
type Row = Page["rows"][number];

const ALL = "all";
const col = dataTableColumns<Row>();

function MetadataCell({ metadata }: { metadata: Row["metadata"] }) {
  const [open, setOpen] = useState(false);
  const entries =
    metadata && typeof metadata === "object" && !Array.isArray(metadata)
      ? Object.entries(metadata)
      : [];
  if (entries.length === 0) return null;

  return (
    <div className="space-y-1">
      <Button
        variant="ghost"
        size="sm"
        className="h-auto p-0 text-xs text-muted-foreground hover:text-foreground cursor-pointer"
        onClick={() => setOpen(!open)}
      >
        {open ? (
          <>
            Hide details <ChevronUp className="ml-1 h-3 w-3" />
          </>
        ) : (
          <>
            Details <ChevronDown className="ml-1 h-3 w-3" />
          </>
        )}
      </Button>
      {open && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
          {entries.map(([key, value]) => (
            <div key={key} className="contents">
              <dt className="text-muted-foreground">{key}</dt>
              <dd className="break-words">
                {typeof value === "string" ? value : JSON.stringify(value)}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

const columns = [
  col.accessor("createdAt", {
    header: "Time",
    size: 170,
    cell: ({ getValue }) => (
      <span className="whitespace-nowrap"><LocalTime date={getValue()} /></span>
    ),
  }),
  col.accessor((r) => actorLabel(r), {
    id: "actor",
    header: "Actor",
    size: 150,
    cell: ({ getValue }) => <span className="font-medium">{getValue()}</span>,
  }),
  col.accessor((r) => AUDIT_ACTIONS[r.action as AuditAction] ?? r.action, {
    id: "action",
    header: "Action",
    size: 220,
  }),
  col.display({
    id: "target",
    header: "Target",
    size: 240,
    cell: ({ row }) => {
      const r = row.original;
      return (
        <div className="min-w-0 space-y-1">
          {r.targetName && <div className="truncate">{r.targetName}</div>}
          <MetadataCell metadata={r.metadata} />
        </div>
      );
    },
  }),
  col.accessor("ip", {
    header: "IP",
    size: 130,
    cell: ({ getValue }) => (
      <span className="text-muted-foreground">{getValue() ?? ""}</span>
    ),
  }),
];

export function AuditLog() {
  const [rows, setRows] = useState<Row[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [action, setAction] = useState(ALL);
  const [actor, setActor] = useState(ALL);
  const [members, setMembers] = useState<{ id: string; name: string }[]>([]);

  useEffect(() => {
    getMembers()
      .then((m) => setMembers(m.map((x) => ({ id: x.user.id, name: x.user.name }))))
      .catch((err) => showError(err, "Failed to load members"));
  }, []);

  // Bumped on every filter change: responses (also "Load more") of an older filter are dropped.
  const generation = useRef(0);
  const load = useCallback(
    (cursor?: string) => {
      const gen = generation.current;
      const current = () => gen === generation.current;
      return getAuditLogPage({
        action: action === ALL ? undefined : (action as AuditAction),
        actor: actor === ALL ? undefined : actor,
        cursor,
      })
        .then((page) => {
          if (!current()) return;
          setRows((prev) => (cursor ? [...prev, ...page.rows] : page.rows));
          setNextCursor(page.nextCursor);
        })
        .catch((err) => {
          if (current()) showError(err, "Failed to load audit log");
        })
        .finally(() => {
          if (current()) setLoading(false);
        });
    },
    [action, actor],
  );

  useEffect(() => {
    generation.current++;
    void load();
  }, [load]);

  const actorOptions = [
    { id: ALL, name: "All actors" },
    { id: "admin", name: "Alphorn admin" },
    { id: "system", name: "System" },
    ...members,
  ];

  return (
    <div className="space-y-4">
      <DataTable
        columns={columns}
        data={rows}
        storageKey="audit-log"
        getRowId={(r) => r.id}
        toolbar={
          <>
            <Select value={action} onValueChange={(v) => {
                setLoading(true);
                setAction(v ?? ALL);
              }}>
              <SelectTrigger className="w-full sm:w-56">
                <SelectValue>
                  {action === ALL ? "All actions" : AUDIT_ACTIONS[action as AuditAction]}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>All actions</SelectItem>
                {Object.entries(AUDIT_ACTIONS).map(([key, label]) => (
                  <SelectItem key={key} value={key}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={actor} onValueChange={(v) => {
                setLoading(true);
                setActor(v ?? ALL);
              }}>
              <SelectTrigger className="w-full sm:w-48">
                <SelectValue>
                  {actorOptions.find((o) => o.id === actor)?.name ?? "Former member"}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {actorOptions.map((o) => (
                  <SelectItem key={o.id} value={o.id}>
                    {o.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </>
        }
        empty={
          <p className="py-8 text-center text-sm text-muted-foreground">
            {loading ? "Loading..." : "No audit entries match."}
          </p>
        }
      />
      {nextCursor && (
        <Button
          variant="outline"
          disabled={loading}
          onClick={() => {
            setLoading(true);
            load(nextCursor);
          }}
          className="cursor-pointer"
        >
          {loading ? "Loading..." : "Load more"}
        </Button>
      )}
    </div>
  );
}
