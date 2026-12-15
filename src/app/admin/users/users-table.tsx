"use client";

import Link from "next/link";
import { DataTable, dataTableColumns } from "@/components/data-table";
import { Badge } from "@/components/ui/badge";
import { formatDate } from "@/lib/format-date";

interface Row {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  twoFactorEnabled: boolean | null;
  disabledAt: Date | null;
  createdAt: Date;
}

const col = dataTableColumns<Row>();

const columns = [
  col.accessor("name", {
    header: "Name",
    cell: ({ row }) => (
      <span className="inline-flex items-center gap-2">
        <Link href={`/admin/users/${row.original.id}`} className="font-medium hover:underline">
          {row.original.name}
        </Link>
        {row.original.disabledAt && <Badge variant="destructive">Locked</Badge>}
      </span>
    ),
  }),
  col.accessor("email", { header: "Email" }),
  col.accessor("emailVerified", { header: "Verified", cell: ({ getValue }) => (getValue() ? "Yes" : "No") }),
  col.accessor("twoFactorEnabled", { header: "Authenticator", cell: ({ getValue }) => (getValue() ? "Yes" : "No") }),
  col.accessor("createdAt", {
    header: "Created",
    // Server renders in UTC, the browser in its own timezone.
    cell: ({ getValue }) => <span suppressHydrationWarning>{formatDate(getValue())}</span>,
  }),
];

export function UsersTable({ rows }: { rows: Row[] }) {
  return (
    <DataTable
      columns={columns}
      data={rows}
      storageKey="admin-users"
      getRowId={(r) => r.id}
      rowHref={(r) => `/admin/users/${r.id}`}
      empty={<p className="text-sm text-muted-foreground">No users found.</p>}
    />
  );
}
