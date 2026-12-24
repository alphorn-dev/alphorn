import type { SVGProps } from "react";
import { Bot, CircleDot, Forward } from "lucide-react";
import { getChannelMeta } from "@/channels/meta";

type IconProps = SVGProps<SVGSVGElement>;

function Telegram(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" {...props}>
      <path
        d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm4.64 6.8c-.15 1.58-.8 5.42-1.13 7.19-.14.75-.42 1-.68 1.03-.58.05-1.02-.38-1.58-.75-.88-.58-1.38-.94-2.23-1.5-.99-.65-.35-1.01.22-1.59.15-.15 2.71-2.48 2.76-2.69.01-.03.01-.14-.07-.2-.08-.06-.19-.04-.28-.02-.12.03-2.02 1.28-5.69 3.77-.54.37-1.03.55-1.47.54-.48-.01-1.4-.27-2.09-.5-.84-.27-1.51-.42-1.45-.88.03-.24.37-.49 1.02-.74 4-1.73 6.67-2.88 8.02-3.45 3.82-1.6 4.62-1.87 5.13-1.88.11 0 .37.03.54.17.14.12.18.28.2.45-.01.06.01.24 0 .38z"
        fill="#29A9EA"
      />
    </svg>
  );
}

function Discord(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" {...props}>
      <path
        d="M19.27 5.33C17.94 4.71 16.5 4.26 15 4a.09.09 0 00-.07.03c-.18.33-.39.76-.53 1.09a16.09 16.09 0 00-4.8 0c-.14-.34-.36-.76-.54-1.09-.01-.02-.04-.03-.07-.03-1.5.26-2.93.71-4.27 1.33-.01 0-.02.01-.03.02-2.72 4.07-3.47 8.03-3.1 11.95 0 .02.01.04.03.05 1.8 1.32 3.53 2.12 5.24 2.65.03.01.06 0 .07-.02.4-.55.76-1.13 1.07-1.74.02-.04 0-.08-.04-.09-.57-.22-1.11-.48-1.64-.78-.04-.02-.04-.08-.01-.11.11-.08.22-.17.33-.25.02-.02.05-.02.07-.01 3.44 1.57 7.15 1.57 10.55 0 .02-.01.05-.01.07.01.11.09.22.17.33.26.04.03.04.09-.01.11-.52.31-1.07.56-1.64.78-.04.01-.05.06-.04.09.32.61.68 1.19 1.07 1.74.03.01.06.02.09.01 1.72-.53 3.45-1.33 5.25-2.65.02-.01.03-.03.03-.05.44-4.53-.73-8.46-3.1-11.95-.01-.01-.02-.02-.04-.02zM8.52 14.91c-1.03 0-1.89-.95-1.89-2.12s.84-2.12 1.89-2.12c1.06 0 1.9.96 1.89 2.12 0 1.17-.84 2.12-1.89 2.12zm6.97 0c-1.03 0-1.89-.95-1.89-2.12s.84-2.12 1.89-2.12c1.06 0 1.9.96 1.89 2.12 0 1.17-.83 2.12-1.89 2.12z"
        fill="#5865F2"
      />
    </svg>
  );
}

function Slack(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" {...props}>
      <path d="M5.042 15.165a2.528 2.528 0 01-2.52 2.523A2.528 2.528 0 010 15.165a2.527 2.527 0 012.522-2.52h2.52v2.52zm1.271 0a2.527 2.527 0 012.521-2.52 2.527 2.527 0 012.521 2.52v6.313A2.528 2.528 0 018.834 24a2.528 2.528 0 01-2.521-2.522v-6.313z" fill="#E01E5A" />
      <path d="M8.834 5.042a2.528 2.528 0 01-2.521-2.52A2.528 2.528 0 018.834 0a2.528 2.528 0 012.521 2.522v2.52H8.834zm0 1.271a2.528 2.528 0 012.521 2.521 2.528 2.528 0 01-2.521 2.521H2.522A2.528 2.528 0 010 8.834a2.528 2.528 0 012.522-2.521h6.312z" fill="#36C5F0" />
      <path d="M18.956 8.834a2.528 2.528 0 012.522-2.521A2.528 2.528 0 0124 8.834a2.528 2.528 0 01-2.522 2.521h-2.522V8.834zm-1.27 0a2.528 2.528 0 01-2.523 2.521 2.527 2.527 0 01-2.52-2.521V2.522A2.527 2.527 0 0115.163 0a2.528 2.528 0 012.523 2.522v6.312z" fill="#2EB67D" />
      <path d="M15.163 18.956a2.528 2.528 0 012.523 2.522A2.528 2.528 0 0115.163 24a2.527 2.527 0 01-2.52-2.522v-2.522h2.52zm0-1.27a2.527 2.527 0 01-2.52-2.523 2.527 2.527 0 012.52-2.52h6.315A2.528 2.528 0 0124 15.163a2.528 2.528 0 01-2.522 2.523h-6.315z" fill="#ECB22E" />
    </svg>
  );
}

function MicrosoftTeams(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" {...props}>
      <path d="M20.625 8.25h-3.75c.621 0 1.125-.504 1.125-1.125V5.25c0-1.243 1.007-2.25 2.25-2.25S22.5 4.007 22.5 5.25c0 1.657-1.343 3-3 3h1.125z" fill="#7B83EB" />
      <path d="M22.5 9.75v4.5a2.25 2.25 0 01-2.25 2.25h-.375a2.25 2.25 0 01-2.25-2.25V9h4.125c.414 0 .75.336.75.75z" fill="#5059C9" />
      <path d="M16.5 7.5a2.625 2.625 0 100-5.25 2.625 2.625 0 000 5.25z" fill="#7B83EB" />
      <path d="M18 9v6.75A3.75 3.75 0 0114.25 19.5h-4.5A3.75 3.75 0 016 15.75V9h12z" fill="#7B83EB" />
      <path d="M13.5 9v7.5a2.25 2.25 0 01-2.25 2.25H5.625A2.25 2.25 0 013.75 16.5V9a.75.75 0 01.75-.75H12.75a.75.75 0 01.75.75z" fill="#4B53BC" />
      <path d="M10.5 11.25H7.5v1.5h1.125v3.75h1.5v-3.75H10.5v-1.5z" fill="white" />
    </svg>
  );
}

function GoogleChat(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" {...props}>
      <path d="M12 2C6.477 2 2 6.477 2 12c0 1.89.525 3.66 1.438 5.168L2.546 20.2A1.5 1.5 0 003.8 21.454l3.032-.892A9.96 9.96 0 0012 22c5.523 0 10-4.477 10-10S17.523 2 12 2z" fill="#00AC47" />
      <path d="M7.5 10.5h3v3h-3v-3z" fill="#fff" opacity=".5" />
      <path d="M13.5 10.5h3v3h-3v-3z" fill="#fff" opacity=".5" />
      <path d="M7.5 10.5h9v1h-9v-1zm0 2h9v1h-9v-1z" fill="#fff" />
    </svg>
  );
}

function Matrix(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" {...props}>
      <path
        d="M.632.55v22.9H2.28V24H0V0h2.28v.55zm7.043 7.26v1.157h.033c.309-.443.683-.784 1.117-1.024.433-.245.936-.365 1.5-.365.54 0 1.033.107 1.488.32.45.214.773.553.96 1.016.309-.39.674-.726 1.098-1.008.424-.283.94-.328 1.49-.328.415 0 .798.048 1.156.143.356.096.66.246.908.448.249.203.441.465.577.786.136.322.204.714.204 1.18v5.458h-1.872v-4.577c0-.263-.012-.508-.034-.73a1.53 1.53 0 00-.166-.577.9.9 0 00-.38-.384c-.166-.096-.392-.144-.68-.144-.287 0-.522.056-.706.166-.183.111-.328.26-.432.448a1.796 1.796 0 00-.22.6c-.04.222-.06.45-.06.683v4.515h-1.872v-4.458c0-.234-.004-.462-.011-.683a1.782 1.782 0 00-.122-.593.888.888 0 00-.347-.42c-.16-.11-.39-.166-.692-.166a1.68 1.68 0 00-.373.054 1.24 1.24 0 00-.426.21 1.27 1.27 0 00-.361.438c-.104.19-.157.443-.157.756v4.862H5.746V7.81zm15.693 15.64V.55H21.72V0H24v24h-2.28v-.55z"
        fill="currentColor"
      />
    </svg>
  );
}

function Mattermost(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" {...props}>
      <path
        d="M12.081 2C6.513 2.045 2.045 6.556 2.09 12.124c.021 2.573.982 4.92 2.555 6.74l-.004.003.08.093c.063.072.132.14.197.21.068.075.137.15.208.222.094.098.192.19.29.284l.08.076a10.046 10.046 0 002.084 1.483l.035.018c.094.054.19.103.285.154.055.03.11.062.166.09.11.056.222.106.335.157l.093.042c.134.059.27.113.407.165l.05.019c.152.056.307.107.463.154.036.01.073.024.11.034.137.04.275.077.414.11l.065.016c.15.035.302.064.454.09l.04.008c.162.027.326.048.49.066l.013.002c.168.017.337.027.507.034l.024.001c.165.006.33.005.497.002h.027c.167-.006.336-.016.504-.031l.005-.001c.174-.017.347-.04.52-.068.03-.005.058-.013.087-.019.155-.028.31-.06.463-.098l.04-.01c.163-.042.325-.088.485-.14l.025-.008c.155-.052.308-.109.459-.17l.059-.024c.145-.061.288-.127.428-.198l.064-.031c.137-.07.271-.145.404-.224l.05-.03a9.875 9.875 0 001.446-1.09 9.956 9.956 0 00.728-.728c.04-.046.086-.088.126-.135l.016-.017a9.965 9.965 0 002.486-6.632C22.055 6.42 17.648 1.955 12.08 2zM11.2 4.306c.166-.008.332-.005.498.003 2.83.143 5.202 2.18 5.742 4.962.595 3.065-1.226 6.08-4.186 7.038V10.7h-3.635c.089-2.423-.27-5.003 1.58-6.394z"
        fill="#1E5CC8"
      />
    </svg>
  );
}

function Webhook(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" {...props}>
      <path
        d="M10.46 8.73a3 3 0 10-4.48.65l2.37 4.12a1 1 0 001.73-1l-2.37-4.12c.42-.58.63-1.3.56-2.04zM15.54 8.73a3 3 0 00-1.55-1.73 3 3 0 00-2.65.14l.01.01a1 1 0 101.01 1.73 1 1 0 011.41.37 1 1 0 01-.37 1.37l.87 1.5a3 3 0 001.27-3.39zM16 13a3 3 0 00-2.24 1H9.21a1 1 0 100 2h4.55A3 3 0 1016 13z"
        fill="currentColor"
      />
      <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="1.5" fill="none" />
    </svg>
  );
}

function ForwardIcon(props: IconProps) {
  return <Forward {...props} />;
}

function Ntfy(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" {...props}>
      <path
        d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 3c1.66 0 3 1.34 3 3s-1.34 3-3 3-3-1.34-3-3 1.34-3 3-3zm0 3.5a.5.5 0 110-1 .5.5 0 010 1zM12 20c-2.76 0-5.2-1.41-6.63-3.54.04-2.2 4.42-3.4 6.63-3.4 2.2 0 6.59 1.2 6.63 3.4C17.2 18.59 14.76 20 12 20z"
        fill="#57A75C"
      />
    </svg>
  );
}

function Pushover(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" {...props}>
      <rect x="3" y="3" width="18" height="18" rx="4" fill="#249DF1" />
      <path d="M8 16V8h3.5c1.93 0 3.5.9 3.5 2.5S13.43 13 11.5 13H10v3H8z" fill="white" />
      <path d="M10 9.5v2h1.5c.83 0 1.5-.33 1.5-1s-.67-1-1.5-1H10z" fill="#249DF1" />
    </svg>
  );
}

function Gotify(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" {...props}>
      <path
        d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2z"
        fill="#3F84E5"
      />
      <path
        d="M16.5 10.5L12 15l-4.5-4.5h3V7h3v3.5h3z"
        fill="white"
      />
    </svg>
  );
}

function Twilio(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" {...props}>
      <path
        d="M12 2C6.477 2 2 6.477 2 12s4.477 10 10 10 10-4.477 10-10S17.523 2 12 2zm0 17.2c-3.972 0-7.2-3.228-7.2-7.2S8.028 4.8 12 4.8s7.2 3.228 7.2 7.2-3.228 7.2-7.2 7.2z"
        fill="#F22F46"
      />
      <circle cx="9.6" cy="9.6" r="1.5" fill="#F22F46" />
      <circle cx="14.4" cy="9.6" r="1.5" fill="#F22F46" />
      <circle cx="9.6" cy="14.4" r="1.5" fill="#F22F46" />
      <circle cx="14.4" cy="14.4" r="1.5" fill="#F22F46" />
    </svg>
  );
}

function Email(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" {...props}>
      <rect x="2" y="4" width="20" height="16" rx="3" fill="#EA4335" />
      <path
        d="M2 7l10 6 10-6"
        stroke="white"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function Sse(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" {...props}>
      <path
        d="M4 12h16M13 5l7 7-7 7"
        stroke="#10B981"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M4 8h10M4 16h10"
        stroke="#10B981"
        strokeWidth="1.5"
        strokeLinecap="round"
        opacity="0.5"
      />
    </svg>
  );
}

function RocketChat(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" {...props}>
      <path
        d="M12 2C6.48 2 2 6.92 2 12.5c0 2.25.84 4.32 2.24 5.93-.14 1.52-.72 2.86-1.72 3.87a.5.5 0 00.36.85c2.09 0 3.78-.73 4.95-1.55A11.35 11.35 0 0012 22c5.52 0 10-4.25 10-9.5S17.52 2 12 2z"
        fill="#F5455C"
      />
    </svg>
  );
}

function Zulip(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" {...props}>
      <path d="M4 5h16L12 11 4 5z" fill="#6492FE" />
      <path d="M4 5v4l8 4-8 4v-4" fill="#6492FE" opacity="0.7" />
      <path d="M20 19H4l8-6 8 6z" fill="#6492FE" />
      <path d="M20 19v-4l-8-4 8-4v4" fill="#6492FE" opacity="0.7" />
    </svg>
  );
}

function PagerDuty(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" {...props}>
      <path
        d="M7 2v14h3.5v-4.5H14c2.76 0 5-2.24 5-5s-2.24-5-5-5H7zm3.5 3H14c.83 0 1.5.67 1.5 1.5S14.83 8 14 8h-3.5V5z"
        fill="#06AC38"
      />
      <path d="M7 18v4h3.5v-4H7z" fill="#06AC38" />
    </svg>
  );
}

function JiraServiceManagement(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" {...props}>
      <path d="M13.5 2 4 13.5h6.5L9 22l10-12h-6.5L13.5 2z" fill="#2684FF" />
    </svg>
  );
}

function Opsgenie(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" {...props}>
      <circle cx="12" cy="6" r="4" fill="#2684FF" />
      <path
        d="M12 12c-4.42 0-8 2.69-8 6v1h16v-1c0-3.31-3.58-6-8-6z"
        fill="#2684FF"
        opacity="0.6"
      />
      <path
        d="M12 14c-5.52 0-10 2.24-10 5v1h20v-1c0-2.76-4.48-5-10-5z"
        fill="#2684FF"
        opacity="0.3"
      />
    </svg>
  );
}

function SendGrid(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" {...props}>
      <rect x="4" y="4" width="5.33" height="5.33" fill="#009DD9" />
      <rect x="9.33" y="4" width="5.33" height="5.33" fill="#1A82E2" />
      <rect x="14.67" y="4" width="5.33" height="5.33" fill="#009DD9" opacity="0.5" />
      <rect x="4" y="9.33" width="5.33" height="5.33" fill="#1A82E2" />
      <rect x="9.33" y="9.33" width="5.33" height="5.33" fill="#009DD9" />
      <rect x="4" y="14.67" width="5.33" height="5.33" fill="#009DD9" opacity="0.5" />
      <rect x="9.33" y="14.67" width="5.33" height="5.33" fill="#1A82E2" />
      <rect x="14.67" y="14.67" width="5.33" height="5.33" fill="#009DD9" />
    </svg>
  );
}

function Mailgun(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" {...props}>
      <rect x="2" y="4" width="20" height="16" rx="3" fill="#F06B54" />
      <path
        d="M2 7l10 6 10-6"
        stroke="white"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="17" cy="14" r="2.5" fill="white" opacity="0.8" />
    </svg>
  );
}

function Vonage(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" {...props}>
      <path
        d="M2 6l10 12L22 6H17l-5 6.5L7 6H2z"
        fill="#6E1E6E"
      />
    </svg>
  );
}

const iconMap: Record<string, React.FC<IconProps>> = {
  telegram: Telegram,
  discord: Discord,
  slack: Slack,
  "microsoft-teams": MicrosoftTeams,
  "google-chat": GoogleChat,
  matrix: Matrix,
  mattermost: Mattermost,
  webhook: Webhook,
  forward: ForwardIcon,
  ntfy: Ntfy,
  pushover: Pushover,
  gotify: Gotify,
  twilio: Twilio,
  email: Email,
  sse: Sse,
  rocketchat: RocketChat,
  zulip: Zulip,
  pagerduty: PagerDuty,
  opsgenie: Opsgenie,
  "jira-service-management": JiraServiceManagement,
  sendgrid: SendGrid,
  mailgun: Mailgun,
  vonage: Vonage,
  "claude-code-task": Bot,
  "github-issue": CircleDot,
};

interface ChannelIconProps extends IconProps {
  /** Icon key from channel meta, or a channel type (resolved via its meta). */
  icon: string;
}

export function ChannelIcon({ icon, ...props }: ChannelIconProps) {
  // Callers often pass the channel type; a few types use a different icon key
  // (smtp -> email, teams -> microsoft-teams, ...).
  const Icon = iconMap[icon] ?? iconMap[getChannelMeta(icon)?.icon ?? ""];
  if (!Icon) return null;
  return <Icon {...props} />;
}
