// Push heartbeats for the worker's periodic jobs (Pulseward, Healthchecks.io and compatible
// push monitors: GET <url> = success, <url>/start, POST <url>/fail with a short message).
// Unset URL = no pings. Never throws and never delays the job: call it with `void`.
// The URL holds the monitor's token, so it is never logged (Sentry and OTel keep only the origin).
const TIMEOUT_MS = 5000;

export async function heartbeat(
  url: string | undefined,
  state: "start" | "success" | "fail",
  message?: string,
): Promise<void> {
  if (!url) return;
  const target = state === "success" ? url : `${url.replace(/\/+$/, "")}/${state}`;
  try {
    await fetch(target, {
      method: message ? "POST" : "GET",
      body: message,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    // Monitoring being down must never affect the job; the monitor alerts on missing pings.
  }
}
