function layout(content: string): string {
  return `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f5;padding:40px 0">
<tr><td align="center">
<table width="480" cellpadding="0" cellspacing="0" style="background:#fff;border-radius:8px;overflow:hidden;box-shadow:0 1px 3px rgba(0,0,0,0.1)">
<tr><td style="padding:32px 40px 24px;text-align:center;border-bottom:1px solid #e4e4e7">
  <span style="font-size:20px;font-weight:700;color:#18181b">Alphorn</span>
</td></tr>
<tr><td style="padding:32px 40px">${content}</td></tr>
<tr><td style="padding:16px 40px 32px;text-align:center">
  <span style="font-size:12px;color:#a1a1aa">Alphorn - Notification Router</span>
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}

function button(url: string, label: string): string {
  return `<table cellpadding="0" cellspacing="0" style="margin:24px 0"><tr><td>
<a href="${escapeHtml(url)}" style="display:inline-block;padding:12px 32px;background:#0d9488;color:#fff;text-decoration:none;border-radius:6px;font-weight:600;font-size:14px">${label}</a>
</td></tr></table>`;
}

export function verificationEmailTemplate(url: string): string {
  return layout(`
    <h2 style="margin:0 0 8px;font-size:18px;color:#18181b">Verify your email address</h2>
    <p style="margin:0 0 4px;font-size:14px;color:#52525b;line-height:1.6">Click the button below to verify your email and activate your account.</p>
    ${button(url, "Verify Email")}
    <p style="margin:0;font-size:12px;color:#a1a1aa">If you didn't create an account, you can ignore this email.</p>
  `);
}

export function existingAccountEmailTemplate(baseUrl: string): string {
  return layout(`
    <h2 style="margin:0 0 8px;font-size:18px;color:#18181b">You already have an account</h2>
    <p style="margin:0 0 4px;font-size:14px;color:#52525b;line-height:1.6">Someone tried to sign up with this email address, which already has an account. If that was you, sign in instead.</p>
    ${button(`${baseUrl}/sign-in`, "Sign In")}
    <p style="margin:0;font-size:12px;color:#a1a1aa">Forgot your password? <a href="${escapeHtml(`${baseUrl}/forgot-password`)}" style="color:#0d9488">Reset it</a>. If this wasn't you, you can ignore this email: nobody got access to your account.</p>
  `);
}

export function invitationEmailTemplate(
  orgName: string,
  inviterName: string,
  acceptUrl: string,
): string {
  return layout(`
    <h2 style="margin:0 0 8px;font-size:18px;color:#18181b">You've been invited</h2>
    <p style="margin:0 0 4px;font-size:14px;color:#52525b;line-height:1.6"><strong>${escapeHtml(inviterName)}</strong> invited you to join <strong>${escapeHtml(orgName)}</strong> on Alphorn.</p>
    ${button(acceptUrl, "Accept Invitation")}
    <p style="margin:0;font-size:12px;color:#a1a1aa">If you don't recognize this invitation, you can ignore this email.</p>
  `);
}

export function passwordResetEmailTemplate(url: string): string {
  return layout(`
    <h2 style="margin:0 0 8px;font-size:18px;color:#18181b">Reset your password</h2>
    <p style="margin:0 0 4px;font-size:14px;color:#52525b;line-height:1.6">Click the button below to reset your password.</p>
    ${button(url, "Reset Password")}
    <p style="margin:0;font-size:12px;color:#a1a1aa">If you didn't request a password reset, you can ignore this email. The link expires in 1 hour.</p>
  `);
}

export function quotaWarningEmailTemplate(args: {
  projectName: string;
  used: number;
  limit: number;
  /** Start of the next usage period, when known. */
  resetsAt: Date | null;
  appUrl: string;
}): string {
  const n = (value: number) => value.toLocaleString("en-US");
  const reached = args.used >= args.limit;
  const until = args.resetsAt
    ? ` until ${args.resetsAt.toLocaleDateString("en-US", { dateStyle: "long", timeZone: "UTC" })}`
    : "";
  return layout(`
    <h2 style="margin:0 0 8px;font-size:18px;color:#18181b">${reached ? "Message quota reached" : "Message quota almost used up"}</h2>
    <p style="margin:0 0 4px;font-size:14px;color:#52525b;line-height:1.6">Your project <strong>${escapeHtml(args.projectName)}</strong> has used ${n(args.used)} of the ${n(args.limit)} messages of the current period.</p>
    <p style="margin:0 0 4px;font-size:14px;color:#52525b;line-height:1.6">${
      reached
        ? `New messages are rejected${until}, unless you get a larger quota.`
        : `Once the quota is used up, new messages are rejected${until}.`
    }</p>
    <p style="margin:0 0 4px;font-size:14px;color:#52525b;line-height:1.6">To get a larger quota, switch to this project in Alphorn and open Billing.</p>
    ${button(args.appUrl, "Open Alphorn")}
    <p style="margin:0;font-size:12px;color:#a1a1aa">You get this email because you are an owner or admin of this project.</p>
  `);
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
