"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { DataTable, dataTableColumns } from "@/components/data-table";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ADMIN_ACTIONS, type AdminActionName } from "@/lib/admin/admin-actions";
import type { AdminLogFilters, getAdminLogPage } from "@/lib/admin/admin-log";
import { formatDateTime } from "@/lib/format-date";
import { showError } from "@/lib/toast-error";
import { loadAdminLog } from "./actions";

type Page = Awaited<ReturnType<typeof getAdminLogPage>>;
type Row = Page["rows"][number];

const ALL = "all";
const col = dataTableColumns<Row>();

function href(filters: AdminLogFilters) {
  const params = new URLSearchParams();
  if (filters.action) params.set("action", filters.action);
  if (filters.target) params.set("target", filters.target);
  const query = params.toString();
  return query ? `/admin/log?${query}` : "/admin/log";
}

function targetHref(r: Row) {
  return `/admin/${r.targetType === "user" ? "users" : "projects"}/${r.targetId}`;
}

// Text only: React escapes every value, metadata is never rendered as HTML.
function Details({ metadata }: { metadata: Row["metadata"] }) {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return null;
  return (
    <span className="text-xs text-muted-foreground">
      {Object.entries(metadata).map(([key, value]) => (
        <span key={key} className="mr-3 inline-block">
          {key}: <span className="text-foreground">{typeof value === "string" ? value : JSON.stringify(value)}</span>
        </span>
      ))}
    </span>
  );
}

const columns = [
  col.accessor("createdAt", {
    header: "Time",
    size: 170,
    // Server renders in UTC, the browser in its own timezone.
    cell: ({ getValue }) => (
      <span className="whitespace-nowrap" suppressHydrationWarning>
        {formatDateTime(getValue())}
      </span>
    ),
  }),
  col.accessor("adminEmail", {
    header: "Admin",
    size: 200,
    cell: ({ getValue }) => <span className="block truncate">{getValue()}</span>,
  }),
  col.accessor((r) => ADMIN_ACTIONS[r.action as AdminActionName] ?? r.action, {
    id: "action",
    header: "Action",
    size: 190,
  }),
  col.display({
    id: "target",
    header: "Target",
    size: 220,
    cell: ({ row }) => {
      const r = row.original;
      const name = r.targetName ?? <span className="font-mono text-xs">{r.targetId}</span>;
      // A deleted target has no page to link to: its name as recorded, marked.
      return r.targetExists ? (
        <Link href={targetHref(r)} className="block truncate hover:underline">
          {name}
        </Link>
      ) : (
        <span className="block truncate">
          {name} <span className="text-muted-foreground">(deleted)</span>
        </span>
      );
    },
  }),
  col.display({
    id: "details",
    header: "Details",
    size: 280,
    cell: ({ row }) => <Details metadata={row.original.metadata} />,
  }),
];

export function AdminLog({ filters, initial }: { filters: AdminLogFilters; initial: Page }) {
  const router = useRouter();
  const [rows, setRows] = useState(initial.rows);
  const [nextCursor, setNextCursor] = useState(initial.nextCursor);
  const [loading, setLoading] = useState(false);

  function loadMore(cursor: string) {
    setLoading(true);
    loadAdminLog({ ...filters, cursor })
      .then((page) => {
        setRows((prev) => [...prev, ...page.rows]);
        setNextCursor(page.nextCursor);
      })
      .catch((err) => showError(err, "Failed to load the admin log"))
      .finally(() => setLoading(false));
  }

  const [targetType, targetId] = filters.target?.split(":") ?? [];
  // Every row is on the filtered target: the newest one has its latest recorded name.
  const targetName = filters.target ? rows[0]?.targetName : null;

  return (
    <div className="space-y-4">
      {filters.target && (
        <p className="text-sm text-muted-foreground">
          Only actions on {targetType}{" "}
          {targetName ? (
            <span className="text-foreground">{targetName}</span>
          ) : (
            <span className="font-mono text-foreground">{targetId}</span>
          )}
          .{" "}
          <Link href={href({ ...filters, target: undefined })} className="text-primary hover:underline">
            Show all
          </Link>
        </p>
      )}
      <DataTable
        columns={columns}
        data={rows}
        storageKey="admin-log"
        getRowId={(r) => r.id}
        toolbar={
          <Select
            value={filters.action ?? ALL}
            onValueChange={(v) =>
              router.push(href({ ...filters, action: v && v !== ALL ? (v as AdminActionName) : undefined }))
            }
          >
            <SelectTrigger className="w-full cursor-pointer sm:w-56">
              <SelectValue>{filters.action ? ADMIN_ACTIONS[filters.action] : "All actions"}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All actions</SelectItem>
              {Object.entries(ADMIN_ACTIONS).map(([key, label]) => (
                <SelectItem key={key} value={key}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        }
        empty={
          <p className="py-8 text-center text-sm text-muted-foreground">
            {filters.action || filters.target ? "No admin actions match these filters." : "No admin actions yet."}
          </p>
        }
      />
      {nextCursor && (
        <Button variant="outline" disabled={loading} onClick={() => loadMore(nextCursor)} className="cursor-pointer">
          {loading ? "Loading..." : "Load more"}
        </Button>
      )}
    </div>
  );
}
