"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ShieldAlert } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

/** Replaces every page but the profile (where the second factor is added) while no project can be opened. */
export function ProjectsLocked({ children }: { children: React.ReactNode }) {
  if (usePathname() === "/profile") return children;
  return (
    <Card className="mx-auto max-w-lg">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <ShieldAlert className="size-5 text-warning" />
          Two-factor authentication required
        </CardTitle>
        <CardDescription>
          Your projects require it. Add a passkey or an authenticator app in the Security tab of
          your profile to open them.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Link href="/profile" className={buttonVariants()}>
          Go to your profile
        </Link>
      </CardContent>
    </Card>
  );
}
