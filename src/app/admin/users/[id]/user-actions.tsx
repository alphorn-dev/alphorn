"use client";

import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { unwrap, type ActionResult } from "@/lib/action-result";
import { showError } from "@/lib/toast-error";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { lockUser, markEmailVerified, resetSecondFactor, signOutEverywhere, unlockUser } from "../../actions";

export function UserActions({
  userId,
  emailVerified,
  locked,
  canLock,
}: {
  userId: string;
  emailVerified: boolean;
  locked: boolean;
  canLock: boolean;
}) {
  const router = useRouter();

  async function run<T>(fn: () => Promise<ActionResult<T>>, success: (data: T) => string, fallback: string) {
    try {
      toast.success(success(unwrap(await fn())));
      router.refresh();
    } catch (err) {
      showError(err, fallback);
    }
  }

  return (
    <div className="flex flex-wrap gap-2">
      <ConfirmDialog
        trigger={<Button variant="outline" className="cursor-pointer">Reset second factor</Button>}
        title="Reset second factor?"
        description="Removes this user's authenticator app and passkeys and signs them out everywhere. They can sign in with their password and set up a new factor."
        confirmLabel="Reset"
        onConfirm={() =>
          run(
            () => resetSecondFactor(userId),
            (d) => `Removed ${d.passkeys} passkeys, ${d.twoFactors} authenticators, ${d.sessions} sessions`,
            "Failed to reset second factor",
          )
        }
      />
      <ConfirmDialog
        trigger={<Button variant="outline" className="cursor-pointer">Sign out everywhere</Button>}
        title="Sign out everywhere?"
        description="Ends all sessions of this user."
        confirmLabel="Sign out"
        onConfirm={() => run(() => signOutEverywhere(userId), () => "Signed out everywhere", "Failed to sign out")}
      />
      {!emailVerified && (
        <ConfirmDialog
          trigger={<Button variant="outline" className="cursor-pointer">Mark email verified</Button>}
          title="Mark email as verified?"
          description="The user's email address is treated as verified without a confirmation link."
          confirmLabel="Mark verified"
          variant="default"
          onConfirm={() => run(() => markEmailVerified(userId), () => "Email marked as verified", "Failed to mark email verified")}
        />
      )}
      {locked ? (
        <ConfirmDialog
          trigger={<Button variant="outline" className="cursor-pointer">Unlock account</Button>}
          title="Unlock account?"
          description="The user can sign in again with any of their sign-in methods."
          confirmLabel="Unlock"
          variant="default"
          onConfirm={() => run(() => unlockUser(userId), () => "Account unlocked", "Failed to unlock account")}
        />
      ) : !canLock ? (
        <p className="self-center text-sm text-muted-foreground">Instance admins cannot be locked.</p>
      ) : (
        <ConfirmDialog
          trigger={<Button variant="outline" className="cursor-pointer">Lock account</Button>}
          title="Lock account?"
          description="Ends all sessions of this user and refuses every new sign-in until the account is unlocked. Their projects, webhooks and API keys keep working."
          confirmLabel="Lock"
          onConfirm={() => run(() => lockUser(userId), () => "Account locked", "Failed to lock account")}
        />
      )}
    </div>
  );
}
