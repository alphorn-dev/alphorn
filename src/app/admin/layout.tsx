import { getSession } from "@/lib/auth/server";
import { isInstanceAdmin } from "@/lib/auth/instance-admin";
import { isBillingEnabled } from "@/lib/billing/paddle";
import { SidebarProvider, SidebarInset, SidebarTrigger } from "@/components/ui/sidebar";
import { AppSidebar } from "@/components/app-sidebar";
import { Separator } from "@/components/ui/separator";
import { BreadcrumbProvider, Breadcrumbs } from "@/components/breadcrumbs";
import { ThemeToggle } from "@/components/theme-toggle";

// No auth gate here: the two-factor notice lives under /admin too, and every page guards
// itself. The nav only renders for listed admins so a 404 for anyone else shows nothing.
export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const session = await getSession();
  if (!session || !isInstanceAdmin(session.user)) {
    return <main className="mx-auto max-w-6xl p-6">{children}</main>;
  }

  // Same shell as the app (src/app/(dashboard)/layout.tsx), with the admin nav.
  return (
    <SidebarProvider>
      <AppSidebar admin billing={isBillingEnabled()} />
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
            <div className="mx-auto max-w-6xl">{children}</div>
          </main>
        </BreadcrumbProvider>
      </SidebarInset>
    </SidebarProvider>
  );
}
