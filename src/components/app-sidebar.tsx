"use client";

import { useEffect } from "react";
import * as Sentry from "@sentry/nextjs";
import Image from "next/image";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { signOut, useSession } from "@/lib/auth/client";
import { OrgSwitcher, type Org } from "./org-switcher";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { APP_VERSION } from "@/lib/version";
import {
  ArrowLeft,
  FolderKanban,
  LayoutDashboard,
  Link2,
  Bell,
  Mail,
  BarChart3,
  CreditCard,
  Settings,
  LogOut,
  ScrollText,
  Shield,
  TriangleAlert,
  User,
  Users,
} from "lucide-react";

const navItems = [
  { title: "Dashboard", href: "/", icon: LayoutDashboard },
  { title: "Webhooks", href: "/webhooks", icon: Link2 },
  { title: "Channels", href: "/channels", icon: Bell },
  { title: "Messages", href: "/messages", icon: Mail },
  { title: "Metrics", href: "/metrics", icon: BarChart3 },
  { title: "Billing", href: "/billing", icon: CreditCard },
  { title: "Settings", href: "/settings", icon: Settings },
];

const adminNavItems = [
  { title: "Overview", href: "/admin", icon: LayoutDashboard },
  { title: "Projects", href: "/admin/projects", icon: FolderKanban },
  { title: "Users", href: "/admin/users", icon: Users },
  { title: "Reports", href: "/admin/reports", icon: BarChart3 },
  { title: "Delivery failures", href: "/admin/deliveries", icon: TriangleAlert },
  { title: "Paddle events", href: "/admin/paddle-events", icon: CreditCard }, // billing only
  { title: "Admin log", href: "/admin/log", icon: ScrollText },
  { title: "Back to app", href: "/", icon: ArrowLeft },
];

type Props =
  // The instance admin area: its own nav, no project context.
  | { admin: true; billing: boolean }
  | {
      admin?: false;
      isAdminOrOwner: boolean;
      isInstanceAdmin: boolean;
      orgs: Org[];
      activeOrgId: string | null;
      lockedOrgIds: string[];
    };

export function AppSidebar(props: Props) {
  const pathname = usePathname();
  const router = useRouter();
  const { data: session } = useSession();
  const { setOpenMobile } = useSidebar();
  // On mobile the sidebar covers the page it just opened.
  const closeMobile = () => setOpenMobile(false);

  // Browser errors carry the user id (no email). Sign-out hard-reloads, which clears it.
  useEffect(() => {
    Sentry.setUser(session?.user?.id ? { id: session.user.id } : null);
  }, [session?.user?.id]);

  const visibleNavItems = props.admin
    ? adminNavItems.filter((item) => item.href !== "/admin/paddle-events" || props.billing)
    : [
        ...navItems.filter(
          (item) =>
            (item.href !== "/settings" && item.href !== "/billing") || props.isAdminOrOwner
        ),
        ...(props.isInstanceAdmin ? [{ title: "Admin", href: "/admin", icon: Shield }] : []),
      ];

  const initials =
    session?.user?.name
      ?.split(" ")
      .map((n) => n[0])
      .join("")
      .toUpperCase()
      .slice(0, 2) || "?";

  return (
    <Sidebar>
      <SidebarHeader className="p-4">
        <Link href="/" onClick={closeMobile} className="flex items-center gap-2 font-bold text-lg tracking-tight">
          <Image src="/logo.svg" alt="Alphorn" width={28} height={28} />
          {props.admin ? "Alphorn admin" : "Alphorn"}
        </Link>
        {!props.admin && (
          <div className="mt-3">
            <OrgSwitcher orgs={props.orgs} activeOrgId={props.activeOrgId} lockedOrgIds={props.lockedOrgIds} />
          </div>
        )}
      </SidebarHeader>

      <SidebarContent className="pt-2">
        <SidebarGroup className="px-2">
          <SidebarGroupContent>
            <SidebarMenu className="gap-1">
              {visibleNavItems.map((item) => {
                const isActive =
                  item.href === "/" || item.href === "/admin"
                    ? pathname === item.href
                    : pathname.startsWith(item.href);
                const Icon = item.icon;
                return (
                  <SidebarMenuItem key={item.href}>
                    <SidebarMenuButton
                      isActive={isActive}
                      render={<Link href={item.href} onClick={closeMobile} />}
                    >
                      <Icon className="h-4 w-4" />
                      <span>{item.title}</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                );
              })}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>

      <SidebarFooter className="p-4">
        <DropdownMenu>
          <DropdownMenuTrigger className="flex w-full items-center gap-3 rounded-md p-2 hover:bg-accent transition-colors">
            <Avatar className="size-8">
              <AvatarFallback className="text-xs">{initials}</AvatarFallback>
            </Avatar>
            <div className="flex-1 text-left text-sm">
              <p className="font-medium truncate">{session?.user?.name}</p>
              <p className="text-muted-foreground text-xs truncate">
                {session?.user?.email}
              </p>
            </div>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-[220px]">
            <DropdownMenuItem
              onClick={() => {
                closeMobile();
                router.push("/profile");
              }}
            >
              <User className="mr-2 h-4 w-4" />
              Profile
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={async () => {
                await signOut();
                // Hard reload to drop all client state from the old session.
                // eslint-disable-next-line @next/next/no-location-assign-relative-destination
                window.location.href = "/sign-in";
              }}
            >
              <LogOut className="mr-2 h-4 w-4" />
              Sign out
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <p className="text-muted-foreground text-[10px] text-center mt-2">
          v{APP_VERSION}
        </p>
      </SidebarFooter>
    </Sidebar>
  );
}
