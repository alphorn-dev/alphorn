import { describe, it, expect } from "vitest";
import { tenderlySource } from "@/lib/webhook-extract/sources/tenderly";

// Delivered alert payload transcribed from the webhook.site capture in Tenderly's docs
// (https://docs.tenderly.co/monitoring/alerts/tutorials/webhooks.md, image
// how-to-use-webhooks-for-alerting-18.webp); logs and input trimmed. Field set also matches
// safe-global/safe-client-gateway src/modules/alerts/routes/entities/schemas/alerts.schema.ts.
const headers = {
  "x-tenderly-signature": "c75ea5b1f9aeb51672bbed070e5a1cc86de0916f60f56af35be7a4f7b5e07986",
  date: "2026-07-22 14:45:03.423359613 +0000 UTC m=+5850293.024571783",
};
const alert = {
  id: "6c9e1be1-6b03-4219-adc2-fd247f0b1d68",
  event_type: "ALERT",
  alert_id: "5de48e6a-8eca-4ec0-acb0-53b641308cc0",
  transaction: {
    network: "11155111",
    network_id: "11155111",
    block_hash: "0xba8417af7fe8e2e722c98a8bc9ed0a72668e92518a98cec89f2ce97d09369cd9",
    block_number: 11327349,
    hash: "0x315d72048d9acdae55d85d06607f746fc736bd8dd9a3ab687d401617e82a3879",
    from: "0xc233843b88CA4d46875CE4CDFBfd64d90633e24C",
    to: "0xcA11bde05977b3631167028862bE2a173976CA11",
    logs: [
      {
        address: "0xD73A91bdcF6891C7642F3e460036e1ef2CC23178",
        topics: ["0x6ff492bf2b4ca1b93a175167d14b3e46085b935cab3f39ca94013000799b93a0"],
        data: "0x",
      },
    ],
    input: "0x82ad56cb",
  },
};

describe("tenderlySource", () => {
  it("detects the Tenderly signature header only", () => {
    expect(tenderlySource.detect(alert, headers)).toBe(true);
    expect(tenderlySource.detect(alert, {})).toBe(false);
    expect(
      tenderlySource.detect({ webhookId: "wh_test", type: "ADDRESS_ACTIVITY", event: { network: "ETH_MAINNET", activity: [] } }, {}),
    ).toBe(false);
  });

  it("formats an alert", () => {
    const r = tenderlySource.extract(alert, headers);
    expect(r.title).toBe("Tenderly alert: tx 0x315d…3879 on chain 11155111");
    expect(r.message).toBe(
      [
        "From 0xc233843b88CA4d46875CE4CDFBfd64d90633e24C",
        "To 0xcA11bde05977b3631167028862bE2a173976CA11",
        "tx 0x315d72048d9acdae55d85d06607f746fc736bd8dd9a3ab687d401617e82a3879",
        "Block 11327349",
        "Alert 5de48e6a-8eca-4ec0-acb0-53b641308cc0",
      ].join("\n"),
    );
    expect(r.priority).toBe(3);
    expect(r.tags).toEqual(["tenderly", "alert", "chain:11155111"]);
  });

  it("marks the test event, which carries a real transaction but no alert id", () => {
    const r = tenderlySource.extract({ ...alert, event_type: "TEST", alert_id: "" }, headers);
    expect(r.title).toBe("Tenderly test webhook: tx 0x315d…3879 on chain 11155111");
    expect(r.message).not.toContain("Alert");
    expect(r.priority).toBe(1);
    expect(r.tags).toEqual(["tenderly", "test", "chain:11155111"]);
  });

  it("does not throw on a malformed payload", () => {
    expect(() => tenderlySource.extract({ transaction: "x", event_type: 5 }, headers)).not.toThrow();
    expect(tenderlySource.extract({}, headers).title).toBe("Tenderly alert");
  });
});
