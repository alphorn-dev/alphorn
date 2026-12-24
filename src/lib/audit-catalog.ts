// Client-safe: no server-only imports (db, security, next/headers). The UI imports this file,
// never "@/lib/audit".

export const AUDIT_ACTIONS = {
  "webhook.create": "Webhook created",
  "webhook.update": "Webhook updated",
  "webhook.delete": "Webhook deleted",
  "webhook.api_key.regenerate": "Webhook API key regenerated",
  "webhook.public_id.regenerate": "Webhook URL regenerated",
  "webhook.require_auth.update": "Webhook authentication changed",
  "webhook.channels.update": "Webhook channels changed",
  "webhook.channel.toggle": "Webhook channel toggled",
  "webhook.github_events.update": "Webhook GitHub events changed",
  "github.connect": "GitHub connected",
  "github.disconnect": "GitHub disconnected",
  "github.suspend": "GitHub installation suspended",
  "github.unsuspend": "GitHub installation unsuspended",
  "channel.create": "Channel created",
  "channel.update": "Channel updated",
  "channel.delete": "Channel deleted",
  "channel.public_id.regenerate": "Channel URL regenerated",
  "project.rename": "Project renamed",
  "project.settings.update": "Project settings changed",
  "project.require_2fa.update": "Two-factor requirement changed",
  "member.invite": "Member invited",
  "invitation.cancel": "Invitation cancelled",
  "invite_link.create": "Invite link created",
  "invite_link.revoke": "Invite link revoked",
  "member.join": "Member joined",
  "member.remove": "Member removed",
  "member.leave": "Member left",
  "member.role.update": "Member role changed",
  "ownership.transfer": "Ownership transferred",
  "billing.plan_change.start": "Plan change started",
  "billing.cancel": "Subscription cancelled",
  "billing.message_pack.purchase": "Message packs purchased",
  "billing.message_pack.reset": "Message packs expired",
  "billing.quota_warning": "Message quota warning sent",
  "subscription.created": "Subscription created",
  "subscription.cancelled": "Subscription cancelled by Paddle",
  "subscription.paused": "Subscription paused",
  "subscription.past_due": "Subscription past due",
  "subscription.reactivated": "Subscription reactivated",
  "subscription.plan_changed": "Subscription plan changed",
  "subscription.updated": "Subscription updated",
  "subscription.override.update": "Limit overrides changed",
  "subscription.plan.update": "Plan set manually",
} as const;

export type AuditAction = keyof typeof AUDIT_ACTIONS;

/** Name shown for the actor of an audit row (user name, "Deleted user", "Alphorn admin", system label). */
export function actorLabel(row: {
  actorType: string;
  actorUserId: string | null;
  actorLabel: string | null;
  actorUser?: { name: string } | null;
}): string {
  if (row.actorType === "user") return row.actorUser?.name ?? "Deleted user";
  if (row.actorType === "admin") return row.actorLabel ?? "Alphorn admin";
  return row.actorLabel ?? "System";
}
