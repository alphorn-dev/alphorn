"use client";

import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { DataTable, dataTableColumns } from "@/components/data-table";
import { RelativeTime } from "@/components/relative-time";

interface ChannelRow {
  channelId: string;
  name: string;
  type: string;
  deleted: boolean;
  projectId: string;
  projectName: string;
  failed: number;
  total: number;
  lastFailure: Date;
}

interface TypeRow {
  type: string;
  failed: number;
  total: number;
  projects: number;
}

const fmt = (n: number) => n.toLocaleString("en-US");
const rate = (failed: number, total: number) => (total === 0 ? "0%" : `${((failed / total) * 100).toFixed(1)}%`);

const channelCol = dataTableColumns<ChannelRow>();
const typeCol = dataTableColumns<TypeRow>();

export function FailingChannelsTable({ rows }: { rows: ChannelRow[] }) {
  const columns = [
    channelCol.accessor("projectName", {
      header: "Project",
      cell: ({ row }) => (
        <Link href={`/admin/projects/${row.original.projectId}`} className="font-medium hover:underline">
          {row.original.projectName}
        </Link>
      ),
    }),
    channelCol.accessor("name", {
      header: "Channel",
      cell: ({ row }) => (
        <span className="inline-flex items-center gap-2">
          <span className="truncate">{row.original.name}</span>
          {row.original.deleted && <Badge variant="outline">deleted</Badge>}
        </span>
      ),
    }),
    channelCol.accessor("type", { header: "Type" }),
    channelCol.accessor("failed", { header: "Failed", cell: ({ getValue }) => fmt(getValue()) }),
    channelCol.accessor("total", { header: "Total", cell: ({ getValue }) => fmt(getValue()) }),
    channelCol.display({ id: "rate", header: "Failure rate", cell: ({ row }) => rate(row.original.failed, row.original.total) }),
    channelCol.accessor("lastFailure", {
      header: "Last failure",
      cell: ({ getValue }) => <RelativeTime date={getValue()} />,
    }),
  ];

  return (
    <DataTable
      columns={columns}
      data={rows}
      storageKey="admin-delivery-failures-channels"
      getRowId={(r) => r.channelId}
      rowHref={(r) => `/admin/projects/${r.projectId}`}
      empty={<p className="text-sm text-muted-foreground">No failed deliveries in this period.</p>}
    />
  );
}

export function FailingTypesTable({ rows }: { rows: TypeRow[] }) {
  const columns = [
    typeCol.accessor("type", { header: "Type" }),
    typeCol.accessor("failed", { header: "Failed", cell: ({ getValue }) => fmt(getValue()) }),
    typeCol.accessor("total", { header: "Total", cell: ({ getValue }) => fmt(getValue()) }),
    typeCol.display({ id: "rate", header: "Failure rate", cell: ({ row }) => rate(row.original.failed, row.original.total) }),
    typeCol.accessor("projects", { header: "Affected projects", cell: ({ getValue }) => fmt(getValue()) }),
  ];

  return (
    <DataTable
      columns={columns}
      data={rows}
      storageKey="admin-delivery-failures-types"
      getRowId={(r) => r.type}
      empty={<p className="text-sm text-muted-foreground">No failed deliveries in this period.</p>}
    />
  );
}
