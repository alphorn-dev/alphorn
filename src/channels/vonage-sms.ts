import { z } from "zod";
import { registerChannel } from "./registry";
import { fetchWithTimeout } from "./fetch";
import { PermanentChannelError, throwIfNotOk } from "./errors";
import { truncate } from "./truncate";
import { meta } from "./vonage-sms.meta";

// Vonage per-message statuses that retries can't fix: 2 missing params,
// 3 invalid params, 4 invalid credentials, 6 invalid message, 7 number barred,
// 8 account barred, 11 account not enabled, 12 message too long, 14 invalid
// signature, 15 illegal sender, 22 invalid network, 29 destination not
// whitelisted, 32 signature disallowed, 33 number deactivated.
const VONAGE_PERMANENT_STATUSES = ["2", "3", "4", "6", "7", "8", "11", "12", "14", "15", "22", "29", "32", "33"];

// Every part is billed. Same cap as Twilio, below Vonage's own limit of 3200 chars.
const VONAGE_TEXT_MAX = 1600;

// GSM 03.38 alphabet and extension table. Anything else needs type "unicode" or arrives garbled.
const GSM_TEXT =
  /^[@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&'()*+,\-./0-9:;<=>?¡A-ZÄÖÑÜ§¿a-zäöñüà^{}\\[~\]|€]*$/;

const configSchema = z.object({
  apiKey: z.string().min(1, "API key is required"),
  apiSecret: z.string().min(1, "API secret is required"),
  from: z.string().min(1, "From number/name is required"),
  to: z.string().min(1, "To number is required"),
});

registerChannel({
  ...meta,
  configSchema,
  async send(config, notification) {
    const { apiKey, apiSecret, from, to } = config;
    const fullText = notification.title
      ? `${notification.title}: ${notification.message}`
      : notification.message;
    // "…" is not in the GSM alphabet and would make every part shorter and the SMS more expensive.
    const text =
      fullText.length > VONAGE_TEXT_MAX && GSM_TEXT.test(fullText)
        ? `${fullText.slice(0, VONAGE_TEXT_MAX - 3)}...`
        : truncate(fullText, VONAGE_TEXT_MAX);
    const res = await fetchWithTimeout("https://rest.nexmo.com/sms/json", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        api_key: apiKey,
        api_secret: apiSecret,
        from,
        to,
        text,
        ...(!GSM_TEXT.test(text) && { type: "unicode" }),
      }),
    });
    await throwIfNotOk(res, "Vonage");
    const data = (await res.json()) as {
      messages: Array<{ status: string; "error-text"?: string }>;
    };
    // One entry per SMS part.
    const parts = data.messages ?? [];
    const failed = parts.filter((part) => part.status !== "0");
    if (failed.length > 0 || parts.length === 0) {
      const status = failed[0]?.status;
      const msg = `Vonage error: ${failed[0]?.["error-text"] ?? "Unknown error"}`;
      if (failed.length < parts.length) {
        // A retry would send, and bill, the accepted parts again.
        throw new PermanentChannelError(`${msg} (${failed.length} of ${parts.length} parts not sent. Not retried to avoid a duplicate.)`);
      }
      if (status != null && VONAGE_PERMANENT_STATUSES.includes(status)) {
        throw new PermanentChannelError(msg);
      }
      throw new Error(msg);
    }
  },
});
