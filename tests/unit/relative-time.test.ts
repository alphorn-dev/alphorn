import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { expect, it } from "vitest";
import { LocalTime, RelativeTime } from "@/components/relative-time";

it("labels times as UTC on the server, which does not know the viewer's timezone", () => {
  const date = new Date("2026-01-05T23:45:00Z");
  expect(renderToString(createElement(LocalTime, { date }))).toContain(">2026-01-05 23:45 UTC<");
  expect(renderToString(createElement(LocalTime, { date, dateOnly: true }))).toContain(">2026-01-05<");
  expect(renderToString(createElement(RelativeTime, { date }))).toContain('title="2026-01-05 23:45 UTC"');
});
