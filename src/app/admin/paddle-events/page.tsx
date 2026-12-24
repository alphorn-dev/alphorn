import Link from "next/link";
import { notFound } from "next/navigation";
import { requireInstanceAdmin } from "@/lib/auth/server";
import { isBillingEnabled } from "@/lib/billing/paddle";
import {
  getPaddleEvents,
  paddleEventFilterSchema,
  paddleEventPageSchema,
  type PaddleEventFilter,
} from "@/lib/admin/paddle-events";
import { Card, CardContent } from "@/components/ui/card";
import { SegmentedNav } from "../segmented-nav";
import { PaddleEventsTable } from "./paddle-events-table";

export const dynamic = "force-dynamic";

const FILTERS: { value: PaddleEventFilter; label: string }[] = [
  { value: "errors", label: "Errors" },
  { value: "unprocessed", label: "Unprocessed" },
  { value: "all", label: "All" },
];

function href(show: PaddleEventFilter, page = 1) {
  const params = new URLSearchParams();
  if (show !== "errors") params.set("show", show);
  if (page > 1) params.set("page", String(page));
  const query = params.toString();
  return query ? `/admin/paddle-events?${query}` : "/admin/paddle-events";
}

export default async function AdminPaddleEventsPage({
  searchParams,
}: {
  searchParams: Promise<{ show?: string; page?: string }>;
}) {
  await requireInstanceAdmin();
  if (!isBillingEnabled()) notFound();
  const params = await searchParams;
  const show = paddleEventFilterSchema.parse(params.show);
  const page = paddleEventPageSchema.parse(params.page);
  const { events, hasMore } = await getPaddleEvents(show, page);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Paddle events</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Paddle webhooks of the last 30 days, newest first. Unprocessed: not applied after 5 minutes.
          </p>
        </div>
        <SegmentedNav
          label="Filter"
          items={FILTERS.map((f) => ({ href: href(f.value), label: f.label, current: f.value === show }))}
        />
      </div>

      <Card className="min-w-0">
        <CardContent>
          <PaddleEventsTable rows={events} />
        </CardContent>
      </Card>

      {(page > 1 || hasMore) && (
        <nav aria-label="Pages" className="flex items-center justify-between text-sm">
          {page > 1 ? (
            <Link href={href(show, page - 1)} className="font-medium hover:underline">
              Newer
            </Link>
          ) : (
            <span />
          )}
          <span className="text-muted-foreground">Page {page}</span>
          {hasMore ? (
            <Link href={href(show, page + 1)} className="font-medium hover:underline">
              Older
            </Link>
          ) : (
            <span />
          )}
        </nav>
      )}
    </div>
  );
}
