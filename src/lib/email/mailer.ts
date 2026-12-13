import nodemailer, { type Transporter } from "nodemailer";

function getSmtpConfig() {
  return {
    host: process.env.SMTP_HOST,
    port: process.env.SMTP_PORT,
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS,
    from: process.env.SMTP_FROM,
  };
}

export function isMailerConfigured(): boolean {
  const { host, port, user, pass, from } = getSmtpConfig();
  // Credentials are optional (local mail catchers, internal relays), but only as a pair.
  return !!(host && port && from) && !user === !pass;
}

let transporter: Transporter | null = null;

function getTransporter(): Transporter {
  if (!transporter) {
    if (!isMailerConfigured()) {
      throw new Error("SMTP is not configured");
    }
    const { host, port: portStr, user, pass } = getSmtpConfig();
    const port = Number(portStr);
    transporter = nodemailer.createTransport({
      host,
      port,
      secure: port === 465,
      // Refuse to send credentials if a man-in-the-middle strips the
      // STARTTLS offer. Without credentials TLS stays opportunistic.
      requireTLS: port !== 465 && Boolean(user),
      // Fail fast like the SMTP channel: nodemailer's defaults (up to 10 min)
      // would hang sign-up, password reset and invites.
      connectionTimeout: 15_000,
      greetingTimeout: 15_000,
      socketTimeout: 30_000,
      auth: user ? { user, pass } : undefined,
    });
  }
  return transporter;
}

/** Resolves with the Message-ID once the SMTP server has accepted the mail. */
export async function sendMail(
  to: string,
  subject: string,
  html: string,
): Promise<string> {
  const transport = getTransporter();
  const info = await transport.sendMail({
    from: getSmtpConfig().from,
    to,
    subject,
    html,
  });
  return info.messageId;
}
