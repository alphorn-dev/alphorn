"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { leaveProject } from "./actions";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { toast } from "sonner";
import { showError } from "@/lib/toast-error";
import { unwrap } from "@/lib/action-result";

export type ProjectRow = { id: string; name: string; role: string };

export function ProjectsCard({ projects }: { projects: ProjectRow[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function leave(project: ProjectRow) {
    setBusy(true);
    try {
      unwrap(await leaveProject(project.id));
      toast.success(`You left ${project.name}`);
      router.refresh();
    } catch (err) {
      showError(err, "Failed to leave the project");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Projects</CardTitle>
        <CardDescription>
          Projects you are a member of. To leave one you own, transfer the ownership in its settings first.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="divide-y rounded-md border">
          {projects.map((p) => (
            <li key={p.id} className="flex min-h-12 items-center gap-3 px-3 py-2">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{p.name}</p>
                <p className="text-xs text-muted-foreground capitalize">{p.role}</p>
              </div>
              {p.role !== "owner" && (
                <ConfirmDialog
                  trigger={
                    <Button variant="ghost" size="sm" disabled={busy}>
                      Leave
                    </Button>
                  }
                  title={`Leave ${p.name}?`}
                  description="You lose access to this project. To come back, you need a new invitation."
                  confirmLabel="Leave"
                  onConfirm={() => leave(p)}
                />
              )}
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
