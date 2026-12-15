"use client";

import Link from "next/link";
import { DataTable, dataTableColumns } from "@/components/data-table";
import { formatDate } from "@/lib/format-date";

interface Row {
  id: string;
  name: string;
  slug: string | null;
  plan: string;
  members: number;
  createdAt: Date;
}

const col = dataTableColumns<Row>();

export function ProjectsTable({ rows, showPlan }: { rows: Row[]; showPlan: boolean }) {
  const columns = [
    col.accessor("name", {
      header: "Name",
      cell: ({ row }) => (
        <Link href={`/admin/projects/${row.original.id}`} className="font-medium hover:underline">
          {row.original.name}
        </Link>
      ),
    }),
    col.accessor("slug", { header: "Slug", cell: ({ getValue }) => getValue() ?? "" }),
    ...(showPlan ? [col.accessor("plan", { header: "Plan" })] : []),
    col.accessor("members", { header: "Members" }),
    col.accessor("createdAt", {
      header: "Created",
      // Server renders in UTC, the browser in its own timezone.
      cell: ({ getValue }) => <span suppressHydrationWarning>{formatDate(getValue())}</span>,
    }),
  ];

  return (
    <DataTable
      columns={columns}
      data={rows}
      storageKey="admin-projects"
      getRowId={(r) => r.id}
      rowHref={(r) => `/admin/projects/${r.id}`}
      empty={<p className="text-sm text-muted-foreground">No projects found.</p>}
    />
  );
}
