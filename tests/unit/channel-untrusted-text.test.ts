import { afterEach, describe, expect, it, vi } from "vitest";
import "@/channels/discord";
import "@/channels/google-chat";
import "@/channels/mattermost";
import "@/channels/rocketchat";
import "@/channels/slack";
import "@/channels/teams";
import "@/channels/zulip";
import { getChannel } from "@/channels/registry";

vi.stubEnv("BETTER_AUTH_SECRET", "test-secret");
afterEach(() => vi.unstubAllGlobals());

const Z = "\u200b";
const config = {
  webhookUrl: "https://chat.example.com/x",
  serverUrl: "https://chat.example.com",
  botEmail: "b@example.com",
  apiKey: "k",
  stream: "s",
  topic: "t",
};

/** What the provider gets as message text. */
async function sent(type: string, message: string, title: string | null = null): Promise<string> {
  const fetchMock = vi.fn().mockResolvedValue(new Response("{}"));
  vi.stubGlobal("fetch", fetchMock);
  await getChannel(type)!.send(config, { title, message }, { channelId: "c", deliveryId: "d" });
  const { body } = fetchMock.mock.calls[0][1];
  if (type === "zulip") return body.get("content");
  const json = JSON.parse(body);
  if (type === "slack") return json.blocks.at(-1).text.text;
  if (type === "discord") return json.embeds[0].description;
  if (type === "google-chat") return json.cards[0].sections[0].widgets[0].textParagraph.text;
  if (type === "teams") return json.attachments[0].content.body.at(-1).text;
  return json.text;
}

describe("slack", () => {
  it.each([
    ["<!channel> <!here|x> <@U123>", `&lt;!channel&gt; &lt;!here|x&gt; &lt;@${Z}U123&gt;`],
    ["hi @here", `hi @${Z}here`],
    ["<https://evil.example|Sign in>", "Sign in (https://evil.example)"],
    ["<evil.example|Sign in>", "&lt;evil.example|Sign in&gt;"],
    ["see <https://a.example/x>", "see https://a.example/x"],
    ["a < b && List<String>", "a &lt; b &amp;&amp; List&lt;String&gt;"],
    ["already &lt;b&gt; &amp; escaped", "already &lt;b&gt; &amp; escaped"],
    ["*bold* `code` ops@example.com", "*bold* `code` ops@example.com"],
    ["https://social.example/@bob", "https://social.example/%40bob"],
  ])("%s", async (input, expected) => {
    expect(await sent("slack", input)).toBe(expected);
  });

  it("never cuts an entity in half", async () => {
    const text = await sent("slack", "<".repeat(3000));
    expect(text.length).toBeLessThanOrEqual(3000);
    expect(text).toMatch(/^(&lt;)+…$/);
  });
});

describe.each(["mattermost", "rocketchat", "zulip"])("%s", (type) => {
  it("breaks mentions in title and message", async () => {
    const text = await sent(type, "@channel (@here) @**all** @*ops* <!channel> <@abc>", "@all");
    expect(text).not.toMatch(/@[\w*]|<!/);
  });

  it("shows where a link goes", async () => {
    expect(await sent(type, "[Status](https://a.example/m/1)")).toBe("Status (https://a.example/m/1)");
    expect(await sent(type, "<https://evil.example|Sign in>")).toBe("Sign in (https://evil.example)");
    const text = await sent(type, "[a](evil.example) [[b](https://x.example)](https://y.example) [c][r]\n[r]: https://z.example\n<evil.example|d>");
    expect(text).not.toMatch(/\]\(|\]:|<[^\n]*\|[^\n]*>/);
  });

  it("keeps other formatting", async () => {
    expect(await sent(type, "- `x` ops@example.com **b**", "T")).toBe("**T**\n- `x` ops@example.com **b**");
  });
});

describe("embeds and cards", () => {
  it.each(["discord", "teams"])("%s shows where a link goes", async (type) => {
    expect(await sent(type, "**b** [Sign in](https://evil.example) Map<A | B> @x")).toBe(
      "**b** Sign in (https://evil.example) Map<A | B> @x",
    );
    expect(await sent(type, "[a](<https://evil.example>)")).not.toContain("](");
  });

  it("google-chat escapes HTML", async () => {
    expect(await sent("google-chat", '<a href="https://evil.example">x</a> & y')).toBe(
      '&lt;a href="https://evil.example"&gt;x&lt;/a&gt; &amp; y',
    );
    expect(await sent("google-chat", "&".repeat(4096))).toMatch(/^(&amp;)+…$/);
  });
});
