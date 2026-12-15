// Every action an instance admin can take, as stored in AdminAction.action. Client-safe.
export const ADMIN_ACTIONS = {
  "subscription.plan.update": "Plan set",
  "subscription.override.update": "Limit overrides changed",
  "admin.user.reset_2fa": "Second factor reset",
  "admin.user.sign_out_everywhere": "Signed out everywhere",
  "admin.user.verify_email": "Email marked verified",
  "admin.user.lock": "Account locked",
  "admin.user.unlock": "Account unlocked",
} as const;

export type AdminActionName = keyof typeof ADMIN_ACTIONS;
