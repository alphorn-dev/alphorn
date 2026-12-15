import { notFound } from "next/navigation";
import Link from "next/link";
import { requireSession } from "@/lib/auth/server";
import { isInstanceAdmin } from "@/lib/auth/instance-admin";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

// Cannot call requireInstanceAdmin(): it redirects here when the second factor is missing.
export default async function AdminTwoFactorPage() {
  const session = await requireSession();
  if (!isInstanceAdmin(session.user)) notFound();

  return (
    <Card className="mx-auto mt-12 max-w-md">
      <CardHeader>
        <CardTitle>Two-factor authentication required</CardTitle>
        <CardDescription>
          The admin area is only available to sessions with a second factor. Enable an authenticator app or a
          passkey in your profile, sign in again and come back.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Link href="/profile" className="text-sm text-primary underline-offset-4 hover:underline">
          Go to profile
        </Link>
      </CardContent>
    </Card>
  );
}
