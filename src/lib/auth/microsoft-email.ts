// Microsoft's fixed tenant id for personal accounts: every such token carries it as `tid`.
const CONSUMER_TENANT_ID = "9188040d-6c67-4c5b-b112-36a304b66dad";

/**
 * Whether Microsoft vouches for the email in an ID token. A work tenant can put any address
 * into `email`, so it only counts with `xms_edov` ("email domain owner verified", an optional
 * claim of the app registration, see .env.example). Personal accounts count by Microsoft's
 * own definition of domain-owner verified; an explicit `xms_edov` still wins.
 * https://learn.microsoft.com/en-us/entra/identity-platform/optional-claims-reference
 */
export function microsoftEmailVerified(profile: { tid?: unknown; xms_edov?: unknown }): boolean {
  const edov = profile.xms_edov;
  if (edov !== undefined) return edov === true || edov === "true";
  return profile.tid === CONSUMER_TENANT_ID;
}
