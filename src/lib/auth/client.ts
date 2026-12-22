import { createAuthClient } from "better-auth/react";
import {
  organizationClient,
  twoFactorClient,
} from "better-auth/client/plugins";
import { passkeyClient } from "@better-auth/passkey/client";

export const authClient = createAuthClient({
  plugins: [
    organizationClient(),
    // No twoFactorPage: its redirect would drop the page the user was heading to. The sign-in
    // form goes to /verify-2fa itself, with the target.
    twoFactorClient(),
    passkeyClient(),
  ],
});

export const { signOut, useSession, twoFactor } = authClient;
