import { redirect } from "next/navigation";
import {
  currentUserOrgs2FAGap,
  getMemberRole,
  getSession,
  isSecondFactorPending,
} from "@/lib/auth/server";
import { isInstanceAdmin } from "@/lib/auth/instance-admin";
import { prisma } from "@/lib/db";
import { SidebarProvider, SidebarInset, SidebarTrigger } from "@/components/ui/sidebar";
import { AppSidebar } from "@/components/app-sidebar";
import { ProjectsLocked } from "./projects-locked";
import { Separator } from "@/components/ui/separator";
import { BreadcrumbProvider, Breadcrumbs } from "@/components/breadcrumbs";
import { ThemeToggle } from "@/components/theme-toggle";

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await getSession();

  if (!session) {
    redirect((await isSecondFactorPending()) ? "/verify-2fa" : "/sign-in");
  }

  // Sidebar data, fetched here so the nav and project switcher render complete on the server.
  const [role, memberships, lockedOrgIds] = await Promise.all([
    getMemberRole(),
    prisma.member.findMany({
      where: { userId: session.user.id },
      select: { organization: { select: { id: true, name: true } } },
      orderBy: { createdAt: "asc" },
    }),
    currentUserOrgs2FAGap(),
  ]);

  // getSession auto-selects an accessible org. If none could be selected and
  // the user has no memberships at all, send them to project creation.
  // If they have memberships but all require 2FA they don't have, ProjectsLocked says so.
  if (!session.session.activeOrganizationId && memberships.length === 0) {
    redirect("/new-project");
  }

  return (
    <SidebarProvider>
      <AppSidebar
        isAdminOrOwner={role === "owner" || role === "admin"}
        isInstanceAdmin={isInstanceAdmin(session.user)}
        orgs={memberships.map((m) => m.organization)}
        activeOrgId={session.session.activeOrganizationId ?? null}
        lockedOrgIds={lockedOrgIds}
      />
      <SidebarInset>
        <BreadcrumbProvider>
        <header className="flex h-12 items-center gap-3 border-b px-6">
          <SidebarTrigger />
          <Separator orientation="vertical" className="h-4" />
          <Breadcrumbs />
          <div className="ml-auto">
            <ThemeToggle />
          </div>
        </header>
        <main className="flex-1 p-6">
          <div className="mx-auto max-w-6xl">
            {!session.session.activeOrganizationId && lockedOrgIds.length > 0 ? (
              <ProjectsLocked>{children}</ProjectsLocked>
            ) : (
              children
            )}
          </div>
        </main>
        </BreadcrumbProvider>
      </SidebarInset>
    </SidebarProvider>
  );
}
