"use client";

import { useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Image from "next/image";
import Link from "next/link";
import { Fingerprint, KeyRound } from "lucide-react";
import { authClient } from "@/lib/auth/client";
import type { EnabledProvider } from "@/lib/auth/providers";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { showError } from "@/lib/toast-error";
import { sanitizeRedirect } from "@/lib/utils";
import { VerificationSentCard } from "../verification-sent-card";

function GitHubIcon(props: React.SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" {...props}>
      <path d="M12 0C5.37 0 0 5.37 0 12c0 5.31 3.435 9.795 8.205 11.385.6.105.825-.255.825-.57 0-.285-.015-1.23-.015-2.235-3.015.555-3.795-.735-4.035-1.41-.135-.345-.72-1.41-1.23-1.695-.42-.225-1.02-.78-.015-.795.945-.015 1.62.87 1.845 1.23 1.08 1.815 2.805 1.305 3.495.99.105-.78.42-1.305.765-1.605-2.67-.3-5.46-1.335-5.46-5.925 0-1.305.465-2.385 1.23-3.225-.12-.3-.54-1.53.12-3.18 0 0 1.005-.315 3.3 1.23.96-.27 1.98-.405 3-.405s2.04.135 3 .405c2.295-1.56 3.3-1.23 3.3-1.23.66 1.65.24 2.88.12 3.18.765.84 1.23 1.905 1.23 3.225 0 4.605-2.805 5.625-5.475 5.925.435.375.81 1.095.81 2.22 0 1.605-.015 2.895-.015 3.3 0 .315.225.69.825.57A12.02 12.02 0 0 0 24 12c0-6.63-5.37-12-12-12z" />
    </svg>
  );
}

function GoogleIcon(props: React.SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" {...props}>
      <path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z" fill="#4285F4" />
      <path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853" />
      <path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" fill="#FBBC05" />
      <path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335" />
    </svg>
  );
}

function MicrosoftIcon(props: React.SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" {...props}>
      <path d="M1 1h10.5v10.5H1V1z" fill="#F25022" />
      <path d="M12.5 1H23v10.5H12.5V1z" fill="#7FBA00" />
      <path d="M1 12.5h10.5V23H1V12.5z" fill="#00A4EF" />
      <path d="M12.5 12.5H23V23H12.5V12.5z" fill="#FFB900" />
    </svg>
  );
}

const providerIcons: Record<string, (props: React.SVGProps<SVGSVGElement>) => React.ReactNode> = {
  github: GitHubIcon,
  google: GoogleIcon,
  microsoft: MicrosoftIcon,
};

// OAuth callback failures redirect here with ?error=CODE (onAPIError.errorURL in src/lib/auth).
// Fixed texts only: error_description comes from the URL, so anyone could put text on this page.
const OAUTH_ERRORS: Record<string, string> = {
  SIGN_IN_BLOCKED: "Sign-in is not allowed for this account. Contact your administrator.",
  SIGNUP_DISABLED: "Sign-ups are disabled. Ask an administrator for an invitation.",
  signup_disabled: "Sign-ups are disabled. Ask an administrator for an invitation.",
  email_not_verified: "Your Microsoft account's email address is not verified. Verify it, or sign in another way.",
  email_change_signed_out: "To confirm your new email address, sign in here first. Then open the link in the email again. If it still does not work, request the change again in your profile.",
  account_not_linked:
    "An account with this email already exists. Sign in the way you did before; if you did that already, verify your email address first.",
};

export function SignInForm({
  providers,
  signupOpen,
}: {
  providers: EnabledProvider[];
  signupOpen: boolean;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const redirectParam = searchParams.get("redirect");
  const redirectTo = redirectParam ? sanitizeRedirect(redirectParam) : null;
  const errorParam = searchParams.get("error");
  const oauthError = errorParam ? (OAUTH_ERRORS[errorParam] ?? "Sign-in failed. Please try again.") : null;
  // Every sign-in that isn't a passkey passes /verify-2fa: it asks for the second factor if the
  // account has one, and forwards straight to the target otherwise.
  const afterFirstFactor = `/verify-2fa?redirect=${encodeURIComponent(redirectTo || "/")}`;
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [socialLoading, setSocialLoading] = useState<string | null>(null);
  const [unverifiedEmail, setUnverifiedEmail] = useState<string | null>(null);

  async function handleProviderSignIn(provider: EnabledProvider) {
    setSocialLoading(provider.id);
    await authClient.signIn.social({
      provider: provider.id,
      callbackURL: afterFirstFactor,
    });
  }

  async function handlePasskeySignIn() {
    setLoading(true);
    const res = await authClient.signIn.passkey();
    if (res?.error) {
      showError(res.error, "Failed to sign in with passkey");
      setLoading(false);
      return;
    }
    router.push(redirectTo || "/");
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);

    const { error } = await authClient.signIn.email({
      email,
      password,
    });

    if (error) {
      if (error.status === 403 && error.code === "TWO_FACTOR_REQUIRED") {
        router.push(afterFirstFactor);
        return;
      }
      if (error.status === 403 && error.code === "EMAIL_NOT_VERIFIED") {
        setUnverifiedEmail(email);
        setLoading(false);
        return;
      }
      showError(error, "Failed to sign in");
      setLoading(false);
      return;
    }

    router.push(afterFirstFactor);
  }

  if (unverifiedEmail) {
    return (
      <VerificationSentCard
        email={unverifiedEmail}
        redirectTo={redirectTo}
        onBack={() => setUnverifiedEmail(null)}
      />
    );
  }

  return (
    <Card>
      <CardHeader className="text-center">
        <Image src="/logo.svg" alt="Alphorn" width={48} height={48} className="mx-auto mb-2" />
        <CardTitle className="text-2xl font-bold inline-flex items-center justify-center gap-2">
          Sign in to Alphorn
        </CardTitle>
        <CardDescription>
          Enter your credentials to access your account
        </CardDescription>
        {oauthError && (
          <p
            role="alert"
            className="mt-2 rounded-md border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive"
          >
            {oauthError}
          </p>
        )}
      </CardHeader>
      {providers.length > 0 && (
        <CardContent className="space-y-4">
          <div
            className={`grid gap-3 ${
              providers.length === 1
                ? "grid-cols-1"
                : providers.length === 3
                  ? "grid-cols-3"
                  : "grid-cols-2"
            }`}
          >
            {providers.map((provider) => {
              const Icon = providerIcons[provider.id];
              return (
                <Button
                  key={provider.id}
                  variant="outline"
                  type="button"
                  disabled={loading || socialLoading !== null}
                  onClick={() => handleProviderSignIn(provider)}
                >
                  {Icon ? (
                    <Icon className="size-4" />
                  ) : (
                    <KeyRound className="size-4" />
                  )}
                  {socialLoading === provider.id ? "Redirecting..." : provider.name}
                </Button>
              );
            })}
          </div>
          <div className="flex items-center gap-3">
            <Separator className="flex-1" />
            <span className="text-xs text-muted-foreground">or</span>
            <Separator className="flex-1" />
          </div>
        </CardContent>
      )}
      <form onSubmit={handleSubmit} className="flex flex-col gap-4">
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="email">Email</Label>
            <Input
              id="email"
              type="email"
              placeholder="you@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              disabled={loading}
            />
          </div>
          {/* Input sits before the link in the DOM so Tab goes email -> password -> forgot link; order-last keeps it visually below. */}
          <div className="flex flex-wrap items-center justify-between gap-y-2">
            <Label htmlFor="password">Password</Label>
            <Input
              id="password"
              type="password"
              placeholder="Your password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              disabled={loading}
              className="order-last basis-full"
            />
            <Link
              href="/forgot-password"
              className="text-xs text-muted-foreground hover:text-primary underline"
            >
              Forgot password?
            </Link>
          </div>
        </CardContent>
        <CardFooter className="flex flex-col gap-3">
          <Button type="submit" className="w-full" disabled={loading}>
            {loading ? "Signing in..." : "Sign in"}
          </Button>
          <Button
            type="button"
            variant="outline"
            className="w-full"
            disabled={loading || socialLoading !== null}
            onClick={handlePasskeySignIn}
          >
            <Fingerprint className="size-4" />
            Sign in with passkey
          </Button>
          {(signupOpen || redirectTo?.startsWith("/accept-invitation/")) && (
            <p className="text-sm text-muted-foreground">
              Don&apos;t have an account?{" "}
              <Link href={redirectTo ? `/sign-up?redirect=${encodeURIComponent(redirectTo)}` : "/sign-up"} className="text-primary underline">
                Sign up
              </Link>
            </p>
          )}
        </CardFooter>
      </form>
    </Card>
  );
}
