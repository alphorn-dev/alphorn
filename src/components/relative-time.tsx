"use client";

import { useSyncExternalStore } from "react";
import { formatDate, formatDateTime, formatRelativeTime } from "@/lib/format-date";

const subscribe = () => () => {};

/** `local` in the viewer's timezone, or `utc` where that is not known yet: on the server and while hydrating. */
function useLocalText(local: (date: Date) => string, utc: (iso: string) => string, date: Date) {
  return useSyncExternalStore(subscribe, () => local(date), () => utc(date.toISOString()));
}

const utcDateTime = (iso: string) => `${iso.slice(0, 16).replace("T", " ")} UTC`;
const utcDate = (iso: string) => iso.slice(0, 10);

/** Absolute date and time (or only the date) in the viewer's timezone. */
export function LocalTime({ date, dateOnly = false }: { date: Date | string; dateOnly?: boolean }) {
  const d = new Date(date);
  const text = useLocalText(dateOnly ? formatDate : formatDateTime, dateOnly ? utcDate : utcDateTime, d);
  return <time dateTime={d.toISOString()}>{text}</time>;
}

/** "5 minutes ago", with the absolute date and time on hover. */
export function RelativeTime({ date }: { date: Date | string }) {
  const d = new Date(date);
  const title = useLocalText(formatDateTime, utcDateTime, d);
  return (
    // Server and client render at different instants; the minute-granular
    // text can legitimately differ between them.
    <time dateTime={d.toISOString()} title={title} suppressHydrationWarning>
      {formatRelativeTime(d)}
    </time>
  );
}
