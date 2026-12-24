"use client";

import { useState } from "react";
import { signOutOtherSessions } from "./actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { LocalTime } from "@/components/relative-time";
import { toast } from "sonner";
import { showError } from "@/lib/toast-error";
import { unwrap } from "@/lib/action-result";

export type SessionRow = {
  id: string;
  device: string;
  ipAddress: string | null;
  signedInAt: Date;
  current: boolean;
};

export function SessionsCard({ sessions }: { sessions: SessionRow[] }) {
  const [busy, setBusy] = useState(false);

  async function signOut(success: string, sessionId?: string) {
    setBusy(true);
    try {
      unwrap(await signOutOtherSessions(sessionId));
      toast.success(success);
    } catch (err) {
      showError(err, "Failed to sign out");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Sessions</CardTitle>
        <CardDescription>
          Devices signed in to your account. If you don&apos;t recognize one, sign it out and change your password.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <ul className="divide-y rounded-md border">
          {sessions.map((s) => (
            <li key={s.id} className="flex min-h-12 items-center gap-3 px-3 py-2">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{s.device}</p>
                <p className="text-xs text-muted-foreground">
                  Signed in <LocalTime date={s.signedInAt} />
                  {s.ipAddress && ` from ${s.ipAddress}`}
                </p>
              </div>
              {s.current ? (
                <Badge variant="secondary">This device</Badge>
              ) : (
                <Button variant="ghost" size="sm" disabled={busy} onClick={() => signOut("Session signed out", s.id)}>
                  Sign out
                </Button>
              )}
            </li>
          ))}
        </ul>
        {sessions.some((s) => !s.current) && (
          <ConfirmDialog
            trigger={
              <Button variant="outline" disabled={busy}>
                Sign out all other devices
              </Button>
            }
            title="Sign out all other devices?"
            description="You stay signed in here. All other devices have to sign in again."
            confirmLabel="Sign out"
            onConfirm={() => signOut("All other devices signed out")}
          />
        )}
      </CardContent>
    </Card>
  );
}
