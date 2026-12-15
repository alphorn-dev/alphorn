"use client";

import Link from "next/link";
import { DataTable, dataTableColumns } from "@/components/data-table";

interface Row {
  id: string;
  name: string;
  messages: number;
  webhooks: number;
  channels: number;
}

const col = dataTableColumns<Row>();
const fmt = (n: number) => n.toLocaleString("en-US");

export function TopProjectsTable({ rows }: { rows: Row[] }) {
  const columns = [
    col.accessor("name", {
      header: "Project",
      cell: ({ row }) => (
        <Link href={`/admin/projects/${row.original.id}`} className="font-medium hover:underline">
          {row.original.name}
        </Link>
      ),
    }),
    col.accessor("messages", { header: "Messages", cell: ({ getValue }) => fmt(getValue()) }),
    col.accessor("webhooks", { header: "Webhooks" }),
    col.accessor("channels", { header: "Channels" }),
  ];

  return (
    <DataTable
      columns={columns}
      data={rows}
      storageKey="admin-top-projects"
      getRowId={(r) => r.id}
      rowHref={(r) => `/admin/projects/${r.id}`}
      empty={<p className="text-sm text-muted-foreground">No messages in this period.</p>}
    />
  );
}
