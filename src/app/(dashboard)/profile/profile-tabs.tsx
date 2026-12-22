"use client";

import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { ProfileSection } from "./profile-section";
import { AuthenticatorAppSection, ChangePasswordCard } from "./authenticator-app-section";
import { PasskeySection, type PasskeyRow } from "./passkey-section";
import { SessionsCard, type SessionRow } from "./sessions-card";
import { ProjectsCard, type ProjectRow } from "./projects-card";
import { DeleteAccountCard } from "./delete-account";
import { ShieldAlert } from "lucide-react";

export function ProfileTabs({
  user,
  orgsRequiring2FACount,
  mailerConfigured,
  userHasPassword,
  userHasTotp,
  passkeys,
  sessions,
  projects,
}: {
  user: { name: string; email: string };
  orgsRequiring2FACount: number;
  mailerConfigured: boolean;
  userHasPassword: boolean;
  userHasTotp: boolean;
  passkeys: PasskeyRow[];
  sessions: SessionRow[];
  projects: ProjectRow[];
}) {
  return (
    <div className="space-y-6">
      {orgsRequiring2FACount > 0 && (
        <div className="flex items-start gap-3 rounded-lg border border-amber-500/50 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            {orgsRequiring2FACount === 1
              ? "1 of your projects requires"
              : `${orgsRequiring2FACount} of your projects require`}{" "}
            two-factor authentication. Add a passkey or an authenticator app in
            the <strong>Security</strong> tab to continue accessing{" "}
            {orgsRequiring2FACount === 1 ? "it" : "them"}.
          </span>
        </div>
      )}

      <Tabs defaultValue="account">
        <TabsList variant="line">
          <TabsTrigger value="account">Account</TabsTrigger>
          <TabsTrigger value="security">Security</TabsTrigger>
          <TabsTrigger value="danger">Danger zone</TabsTrigger>
        </TabsList>

        <TabsContent value="account" className="mt-6 space-y-6">
          <ProfileSection
            user={user}
            mailerConfigured={mailerConfigured}
            userHasPassword={userHasPassword}
          />
          {projects.length > 0 && <ProjectsCard projects={projects} />}
        </TabsContent>

        <TabsContent value="security" className="mt-6 space-y-6">
          <PasskeySection passkeys={passkeys} userHasPassword={userHasPassword} />
          <AuthenticatorAppSection userHasPassword={userHasPassword} />
          {userHasPassword && <ChangePasswordCard />}
          <SessionsCard sessions={sessions} />
        </TabsContent>

        <TabsContent value="danger" className="mt-6">
          <DeleteAccountCard
            hasPassword={userHasPassword}
            hasTotp={userHasTotp}
            hasPasskey={passkeys.length > 0}
          />
        </TabsContent>
      </Tabs>
    </div>
  );
}
