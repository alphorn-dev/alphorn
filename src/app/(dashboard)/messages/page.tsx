import { getMessagesForOrg, getAllTagsForOrg, getWebhooksForFilter } from "./actions";
import type { MessageFilters } from "./actions";
import { SendMessageDialog } from "./send-message-dialog";
import { MessagesTable } from "./messages-table";
import { getMemberRole } from "@/lib/auth/server";
import { getChannelsForOrg } from "../channels/actions";

export default async function MessagesPage({
  searchParams,
}: {
  searchParams: Promise<MessageFilters>;
}) {
  const params = await searchParams;
  const [result, allTags, webhooks, channels, role] = await Promise.all([
    getMessagesForOrg(params),
    getAllTagsForOrg(),
    getWebhooksForFilter(),
    getChannelsForOrg(),
    getMemberRole(),
  ]);
  const isAdminOrOwner = role === "owner" || role === "admin";

  return (
    <div>
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Messages</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            View your notification message history.
          </p>
        </div>
        {isAdminOrOwner && <SendMessageDialog />}
      </div>

      <MessagesTable
        messages={result.messages}
        total={result.total}
        totalCapped={result.totalCapped}
        page={result.page}
        pageSize={result.pageSize}
        allTags={allTags}
        webhooks={webhooks}
        channels={channels.map((c) => ({ id: c.id, name: c.name }))}
        filters={result.filters}
      />
    </div>
  );
}
