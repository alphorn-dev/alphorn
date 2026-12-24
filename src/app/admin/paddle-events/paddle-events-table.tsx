"use client";

import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { CopyButton } from "@/components/copy-button";
import { DataTable, dataTableColumns } from "@/components/data-table";
import { ExpandableError } from "@/components/expandable-error";
import { RelativeTime } from "@/components/relative-time";

interface Row {
  id: string;
  type: string;
  createdAt: Date;
  state: "processed" | "error" | "unprocessed";
  error: string | null;
  project: { id: string; name: string } | null;
}

const STATE_VARIANT = { processed: "secondary", error: "destructive", unprocessed: "outline" } as const;
const col = dataTableColumns<Row>();

export function PaddleEventsTable({ rows }: { rows: Row[] }) {
  const columns = [
    col.accessor("createdAt", { header: "Time", cell: ({ getValue }) => <RelativeTime date={getValue()} /> }),
    col.accessor("id", {
      header: "Event id",
      size: 260,
      cell: ({ getValue }) => (
        <span className="inline-flex items-center gap-1">
          <span className="truncate font-mono text-xs">{getValue()}</span>
          <CopyButton value={getValue()} label="Copy event id" variant="ghost" size="icon-xs" className="shrink-0" />
        </span>
      ),
    }),
    col.accessor("type", { header: "Type" }),
    col.accessor("state", {
      header: "State",
      cell: ({ getValue }) => <Badge variant={STATE_VARIANT[getValue()]}>{getValue()}</Badge>,
    }),
    col.accessor("error", {
      header: "Error",
      size: 320,
      cell: ({ getValue }) => {
        const error = getValue();
        return error ? <ExpandableError error={error} /> : null;
      },
    }),
    col.accessor("project", {
      header: "Project",
      cell: ({ getValue }) => {
        const project = getValue();
        return project ? (
          <Link href={`/admin/projects/${project.id}`} className="font-medium hover:underline">
            {project.name}
          </Link>
        ) : (
          <span className="text-muted-foreground">-</span>
        );
      },
    }),
  ];

  return (
    <DataTable
      columns={columns}
      data={rows}
      storageKey="admin-paddle-events"
      getRowId={(r) => r.id}
      empty={<p className="text-sm text-muted-foreground">No events.</p>}
    />
  );
}
