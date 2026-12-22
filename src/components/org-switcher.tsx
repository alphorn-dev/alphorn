"use client";

import { useState } from "react";
import { useRouter, usePathname } from "next/navigation";
import { showError } from "@/lib/toast-error";
import { authClient } from "@/lib/auth/client";
import { generateOrgSlug } from "@/lib/org-slug";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useSidebar } from "@/components/ui/sidebar";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ChevronsUpDown, Check, Plus, ShieldAlert } from "lucide-react";
import { toast } from "sonner";

export interface Org {
  id: string;
  name: string;
}

// Props come from the dashboard layout; router.refresh() re-renders it with fresh data.
export function OrgSwitcher({
  orgs,
  activeOrgId,
  lockedOrgIds,
}: {
  orgs: Org[];
  activeOrgId: string | null;
  lockedOrgIds: string[];
}) {
  const router = useRouter();
  const pathname = usePathname();
  const { setOpenMobile } = useSidebar();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [newOrgName, setNewOrgName] = useState("");
  const [creating, setCreating] = useState(false);
  const activeOrg = orgs.find((o) => o.id === activeOrgId) ?? null;

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setCreating(true);
    try {
      const { error } = await authClient.organization.create({
        name: newOrgName,
        slug: generateOrgSlug(newOrgName),
      });
      if (error) {
        showError(error, "Failed to create project");
        return;
      }
    } catch (err) {
      showError(err, "Failed to create project");
      return;
    } finally {
      setCreating(false);
    }
    setDialogOpen(false);
    setNewOrgName("");
    showNewProject();
  }

  function showNewProject() {
    setOpenMobile(false);
    // Leave detail pages and drop list filters: their ids belong to the previous project.
    const list = pathname?.match(/^\/(webhooks|channels|messages)(\/|$)/);
    // push alone keeps the shared layout (sidebar props); refresh re-renders it for the new project.
    if (list) router.push(`/${list[1]}`);
    router.refresh();
  }

  async function handleSelect(orgId: string) {
    await authClient.organization.setActive({ organizationId: orgId });
    showNewProject();
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button variant="outline" className="w-full justify-between" />
          }
        >
          <span className="truncate">
            {activeOrg?.name || "Select project"}
          </span>
          <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-[220px]">
          {orgs.length === 0 && (
            <div className="px-2 py-1.5 text-sm text-muted-foreground">
              No projects yet
            </div>
          )}
          {orgs.map((org) => {
            const isLocked = lockedOrgIds.includes(org.id);
            return (
              <DropdownMenuItem
                key={org.id}
                className={isLocked ? "opacity-50" : ""}
                onClick={() => {
                  if (isLocked) {
                    toast.error(
                      "This project requires two-factor authentication. Add a passkey or an authenticator app in your profile to access it.",
                    );
                    return;
                  }
                  handleSelect(org.id);
                }}
              >
                <span className="flex-1 truncate">{org.name}</span>
                {isLocked ? (
                  <ShieldAlert className="ml-2 h-4 w-4 text-muted-foreground" />
                ) : activeOrg?.id === org.id ? (
                  <Check className="ml-2 h-4 w-4" />
                ) : null}
              </DropdownMenuItem>
            );
          })}
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={() => setDialogOpen(true)}>
            <Plus className="mr-2 h-4 w-4" />
            Create project
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Create project</DialogTitle>
            <DialogDescription>
              Create a new project to organize your webhooks and channels.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreate}>
            <div className="space-y-4 py-4">
              <div className="space-y-2">
                <Label htmlFor="org-name">Project name</Label>
                <Input
                  id="org-name"
                  value={newOrgName}
                  onChange={(e) => setNewOrgName(e.target.value)}
                  placeholder="My Project"
                  required
                  disabled={creating}
                />
              </div>
            </div>
            <DialogFooter>
              <Button type="submit" disabled={creating}>
                {creating ? "Creating..." : "Create project"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
